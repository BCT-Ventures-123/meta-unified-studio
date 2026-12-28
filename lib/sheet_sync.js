'use strict';

const {
  loadStore,
  saveStore,
  updateQueueItemPatch,
  appendLaunchLog,
  appendTeamActivity
} = require('./store');
const {
  normalizeActId,
  fetchAllMeta,
  metaRequest,
  createCampaignShell,
  createAdSet,
  createAdsForAdSet,
  trimAdsetActiveAdsToCap,
  resolveGeo,
  resolveExcludeGeo,
  resolveIGTargeting,
  effectiveDestUrl,
  freeAccountQuotaWithLock,
  rollbackEmptyAdSet,
  rollbackEmptyCampaign,
  runBoundedPool,
  adSetHasVideoMedia
} = require('./meta');
const { listFilesInDriveFolder, parseAdNumbersList } = require('./drive');
const { resolveDualProductDrivePlan } = require('./drive_memory');
const { queryCachedTopAds, deployTopAdsIntoAdSet, getLastTopAdsScan } = require('./top_ads');
const { adNumberFromName } = require('./analyzer_pusher');
const { appendActivity } = require('./activity_log');

function logSheetActivity(fields = {}) {
  try {
    appendActivity({
      cat: 'sheet_launch',
      source: fields.sheetTitle || 'Google Sheet / Excel',
      ...fields
    });
  } catch {}
}

function adProdTagFromName(name, fallback = 'ANY') {
  const s = String(name || '').trim();
  if (/^MT(?:[\s_\-|]|$)/i.test(s)) return 'MT';
  if (/^AT(?:[\s_\-|]|$)/i.test(s)) return 'AT';
  return fallback;
}

function todayIstYmd() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}

function isCreatedTodayIst(iso, todayYmd = todayIstYmd()) {
  if (!iso) return false;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return false;
  return d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }) === todayYmd;
}

function normalizeMatchText(s) {
  return String(s || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function offerMatchAliases(offer) {
  const o = normalizeMatchText(offer);
  if (!o) return [];
  if (o === '10sec video' || o === '10 sec video' || o === '10sec') return ['10sec video', '10 sec video'];
  if (o === 'pack of 3' || o === 'pack 3' || o === 'pack3') return ['pack of 3', 'pack 3', 'pack3'];
  if (o === 'dr 1st' || o === 'dr1st' || o === 'dr first') return ['dr 1st', 'dr1st', 'dr first'];
  if (o === '6in1' || o === '6 in 1') return ['6in1', '6 in 1'];
  return [o];
}

function langMatchAliases(lang) {
  const l = normalizeMatchText(lang);
  if (!l) return [];
  if (l === 'marwari' || l === 'marwadi' || l === 'marvari') return ['marwari', 'marwadi', 'marvari'];
  return [l];
}

function adsetMatchesSheetRow(liveAdsetName, { product = '', offer = '', lang = '', campProduct = 'AT' } = {}) {
  const sn = normalizeMatchText(liveAdsetName);
  if (!sn) return false;
  const reqProd = String(product || campProduct || 'AT').toUpperCase();
  if (reqProd === 'AT' || reqProd === 'MT') {
    const liveProd = adProdTagFromName(liveAdsetName, campProduct || 'AT');
    if (liveProd !== reqProd) return false;
  }
  const oAliases = offerMatchAliases(offer);
  if (!oAliases.length || !oAliases.some(a => sn.includes(a))) return false;
  const lAliases = langMatchAliases(lang);
  if (lAliases.length && !lAliases.some(l => sn.includes(l))) return false;
  return true;
}

function summarizeCurAdsByProd(curAds = []) {
  const activeByProd = { AT: [], MT: [], ANY: [] };
  const allByProd = { AT: [], MT: [], ANY: [] };
  const activeNums = new Set();
  const pausedByNum = new Map();
  let activeCount = 0;
  for (const ad of (curAds || [])) {
    const n = adNumberFromName(ad.name);
    const pTag = adProdTagFromName(ad.name, 'ANY');
    if (n != null && n > 0) {
      allByProd[pTag].push(n);
      if (ad.status === 'ACTIVE') {
        activeByProd[pTag].push(n);
        activeNums.add(n);
      } else if (!pausedByNum.has(n)) {
        pausedByNum.set(n, ad);
      }
    }
    if (ad.status === 'ACTIVE') activeCount++;
  }
  return { activeByProd, allByProd, activeNums, pausedByNum, activeCount };
}

function createSheetDriveHelper() {
  const driveCache = new Map();
  async function fetchCachedDriveFolder(product, offer, lang) {
    const k = `${String(product || 'AT').toUpperCase()}|${offer}|${lang}`;
    if (!driveCache.has(k)) {
      const p = listFilesInDriveFolder(product, offer, lang, 1)
        .then(res => ({
          files: res?.files || [],
          offerName: res?.offerName || offer,
          langFolderName: res?.langFolderName || lang,
          reason: res?.reason || ''
        }))
        .catch(err => ({ files: [], offerName: offer, langFolderName: lang, reason: err.message || 'Drive lookup error' }));
      driveCache.set(k, p);
    }
    return driveCache.get(k);
  }
  async function getDriveFiles(product, offer, lang) {
    const prod = String(product || 'AT').toUpperCase();
    if (prod !== 'BOTH') return fetchCachedDriveFolder(prod, offer, lang);
    const [atD, mtD] = await Promise.all([
      fetchCachedDriveFolder('AT', offer, lang),
      fetchCachedDriveFolder('MT', offer, lang)
    ]);
    const files = [
      ...(atD.files || []).map(g => ({ ...g, _product: 'AT' })),
      ...(mtD.files || []).map(g => ({ ...g, _product: 'MT' }))
    ];
    return {
      files,
      reason: files.length ? '' : (atD.reason || mtD.reason || 'Empty AT & MT Drive folders')
    };
  }
  async function planDriveGroups(acct, { product, offer, lang, count, driveStartNum = 1, explicitAdNumbers = [], adsetId = '', liveByProd = null, anyByProd = null, targetTotal = null }) {
    return resolveDualProductDrivePlan({
      product,
      offer,
      lang,
      adsCount: count,
      driveStartNum,
      explicitAdNumbers,
      acct,
      adsetId,
      existingLiveByProd: liveByProd,
      existingAnyByProd: anyByProd,
      targetTotal,
      fetchProductGroups: (p, o, l) => fetchCachedDriveFolder(p, o, l)
    });
  }
  return { getDriveFiles, planDriveGroups };
}
const {
  acquireAccountLock,
  waitForAccountLock,
  releaseAccountLock,
  isJobStopped,
  getAccountApiSnapshot,
  probeAccountMetaUsage
} = require('./gateway');

async function collectAllMeta(pathOrUrl, token, opts = {}) {
  const rows = [];
  await fetchAllMeta(pathOrUrl, token, row => rows.push(row), opts);
  return rows;
}

async function waitForHeadroom(acctName, shouldStop) {
  while (true) {
    if (shouldStop()) throw new Error('STOPPED: Cancelled by user.');
    let snap = getAccountApiSnapshot(acctName);
    if (snap.waitingReset && (!snap.cooldownUntil || snap.cooldownUntil <= Date.now())) {
      snap = await probeAccountMetaUsage(acctName);
    }
    if (!snap.inCooldown && snap.effectivePct < 88) return;
    const waitMs = Math.max(15000, Math.min(45000, (snap.cooldownSecLeft || 30) * 1000));
    await new Promise(r => setTimeout(r, waitMs));
  }
}

/**
 * Sync/Fix selected Sheet campaigns against live Meta without relaunching existing campaigns:
 * - Missing campaign on Meta -> create new campaign + valid ad sets
 * - Existing campaign on Meta -> create missing launchable ad sets, top up under-cap ad sets
 *   (Ad # or Top Ads + Drive fallback), and pause extra active ads beyond Ads cap (default 6).
 */
async function syncSheetCampaigns({
  campaigns = [],
  launchStatus = 'ACTIVE',
  userName = 'Team',
  jobId = '',
  existingOnly = false,
  sheetTitle = '',
  onLog = () => {}
} = {}) {
  const st = loadStore();
  const shouldStop = () => isJobStopped(jobId);
  const srcLabel = sheetTitle || (existingOnly ? 'Sheet (Existing Camp)' : 'Google Sheet / Excel');

  const byAcct = new Map();
  for (const c of campaigns) {
    const aName = String(c.accountName || '').toUpperCase();
    if (!aName || !st.accounts[aName]) continue;
    if (!byAcct.has(aName)) byAcct.set(aName, []);
    byAcct.get(aName).push(c);
  }

  const { getDriveFiles, planDriveGroups } = createSheetDriveHelper();

  const summary = {
    campaignsChecked: 0,
    campaignsCreated: 0,
    adsetsCreated: 0,
    adsPushed: 0,
    adsPaused: 0,
    skippedAlreadyLaunchedToday: 0,
    emptyDriveSkipped: [],
    missingAdNumbersInDrive: [],
    blankAdNumberRows: [],
    errors: [],
    byAccount: {}
  };
  const todayYmd = todayIstYmd();

  await Promise.all(Array.from(byAcct.entries()).map(async ([acctName, campList]) => {
    const rawAcct = st.accounts[acctName];
    const acct = { ...rawAcct, name: acctName, id: normalizeActId(rawAcct.id) };
    const acq = await waitForAccountLock(
      acctName,
      { holder: userName, task: existingOnly ? 'Sheet Existing-Camp AdSet Launch' : 'Sheet Sync/Fix', detail: `${campList.length} camp(s)`, jobId },
      {
        shouldStop,
        maxWaitMs: 30 * 60 * 1000,
        onWait: (lk, waitedSec) => {
          onLog(`⏳ [${acctName}] Account busy (${(lk && lk.task) || 'another task'} by ${(lk && lk.holder) || 'team'}) — waiting in queue (${waitedSec}s)...`, 'info');
        }
      }
    );
    if (!acq.ok) {
      const lockMsg = `${acctName}: ${acq.error || 'Account busy with another task.'}`;
      summary.errors.push(lockMsg);
      onLog(`⚠️ [${acctName}] Skipped — ${acq.error || 'Account busy with another task.'}`, 'warn');
      logSheetActivity({
        user: userName, jobId, sheetTitle: srcLabel, account: acctName,
        action: 'SHEET_ACCOUNT_LOCKED', status: 'FAILED', error: lockMsg
      });
      return;
    }

    const acctStats = { campaignsChecked: 0, campaignsCreated: 0, adsetsCreated: 0, adsPushed: 0, adsPaused: 0, skippedToday: 0, skippedEmpty: 0, errors: 0 };
    summary.byAccount[acctName] = acctStats;

    try {
      const uploadCache = new Map();
      const normCampKey = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      const liveCamps = await collectAllMeta(`/${acct.id}/campaigns?fields=id,name,status,effective_status,created_time,daily_budget,lifetime_budget,bid_strategy&limit=200`, acct.token, { accountName: acctName, shouldStop });
      const liveByName = new Map();
      const liveById = new Map();
      for (const lc of liveCamps) {
        if (lc.id) liveById.set(String(lc.id).trim(), lc);
        const k = normCampKey(lc.name);
        if (!liveByName.has(k)) liveByName.set(k, []);
        liveByName.get(k).push(lc);
      }

      const lastScan = getLastTopAdsScan();
      void lastScan;

      for (const camp of campList) {
        if (shouldStop()) break;
        acctStats.campaignsChecked++;
        summary.campaignsChecked++;

        const campName = String(camp.campName || '').trim();
        const explicitCampId = String(camp.campaignId || '').trim();
        const matches = liveByName.get(normCampKey(campName)) || [];
        const existingCamp = (explicitCampId && liveById.get(explicitCampId)) || matches.find(x => x.status === 'ACTIVE') || matches[0] || null;
        const effCampStatus = launchStatus === 'SHEET' ? (camp.launchStatus || 'ACTIVE') : launchStatus;
        const destUrl = effectiveDestUrl(acct, camp.destUrl, camp.product || 'AT');

        if (!existingCamp) {
          if (existingOnly) {
            const missMsg = `${acctName} | ${campName || explicitCampId}: Existing campaign not found on Meta (ID: ${explicitCampId || 'none'}) — skipped.`;
            acctStats.errors++;
            summary.errors.push(missMsg);
            onLog(`⚠️ [${acctName}] ${missMsg}`, 'warn');
            logSheetActivity({
              user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: campName,
              target: campName || explicitCampId, targetId: explicitCampId, action: 'SHEET_CAMPAIGN_MISSING',
              status: 'FAILED', error: missMsg
            });
            continue;
          }
          // Campaign missing from Meta -> launch cleanly (skipping Drive-empty ad sets)
          const validSets = [];
          for (const as of (camp.adsets || [])) {
            const product = as.product || camp.product || 'AT';
            const targetCap = Math.max(1, Math.min(50, parseInt(as.adsCount, 10) || 6));
            const wantedNums = parseAdNumbersList(as.driveAdNumbers);
            if (!wantedNums.length) {
              summary.blankAdNumberRows.push({ account: acctName, campName, offer: as.offer, lang: as.lang });
            }
            const drv = await getDriveFiles(product, as.offer, as.lang);
            const drvByNum = new Map(drv.files.map(f => [f.num, f]));
            const plan = await planDriveGroups(acct, {
              product,
              offer: as.offer,
              lang: as.lang,
              count: wantedNums.length ? Math.min(targetCap, wantedNums.length) : targetCap,
              driveStartNum: as.driveStartNum || 1,
              explicitAdNumbers: wantedNums
            });
            const chosenGroups = (plan.groups || []).slice(0, targetCap);
            if (wantedNums.length) {
              const missingInDrv = wantedNums.filter(n => !drvByNum.has(n));
              if (missingInDrv.length) {
                summary.missingAdNumbersInDrive.push({ account: acctName, campName, offer: as.offer, lang: as.lang, missingNums: missingInDrv });
              }
            }
            if (!chosenGroups.length) {
              acctStats.skippedEmpty++;
              summary.emptyDriveSkipped.push({ account: acctName, campName, offer: as.offer, lang: as.lang, reason: plan.reason || drv.reason || 'Empty Drive folder' });
              continue;
            }
            validSets.push({ as, product, chosenGroups, wrapResets: plan.wrapResets || [], targetCap });
          }

          if (!validSets.length) {
            onLog(`⚠️ [${acctName}] "${campName}": 0 launchable ad sets (all Drive folders empty).`, 'warn');
            continue;
          }

          const [preGeo, preExcludeGeo, preIG] = await Promise.all([
            resolveGeo(camp.state, acct.token),
            resolveExcludeGeo(camp.excludeState, acct.token, camp.state),
            camp.ig && !/broad/i.test(camp.ig) ? resolveIGTargeting(camp.ig, acct.token, acct.id) : Promise.resolve(null)
          ]);

          const campSpec = { ...camp, destUrl, launchStatus: effCampStatus };
          const newCampId = await createCampaignShell(acct, campSpec);
          let setsMadeHere = 0;

          for (const item of validSets) {
            if (shouldStop()) break;
            let newAsId = null;
            try {
              await waitForHeadroom(acctName, shouldStop);
              const subSpec = {
                ...campSpec,
                ...item.as,
                accountName: acctName,
                product: item.product,
                adsCount: item.chosenGroups.length,
                destUrl: effectiveDestUrl(acct, camp.destUrl, item.product),
                launchStatus: effCampStatus,
                _preResolvedGeo: preGeo,
                _preResolvedExcludeGeo: preExcludeGeo,
                _preResolvedIG: preIG,
                _preResolvedGroups: item.chosenGroups,
                _wrapResets: item.wrapResets || [],
                _hasVideo: adSetHasVideoMedia(item.chosenGroups)
              };
              newAsId = await createAdSet(acct, subSpec, newCampId);
              const ids = await createAdsForAdSet(acct, subSpec, newAsId, () => {}, shouldStop, uploadCache);
              setsMadeHere++;
              acctStats.adsetsCreated++;
              summary.adsetsCreated++;
              acctStats.adsPushed += (ids || []).length;
              summary.adsPushed += (ids || []).length;
              logSheetActivity({
                user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: campName,
                adset: item.as.asName || `${item.as.offer}/${item.as.lang}`, targetId: String(newAsId),
                action: 'SHEET_ADSET_CREATED', status: 'SUCCESS',
                change: `${(ids || []).length} ad(s)`,
                detail: `Created Ad Set "${item.as.asName || `${item.as.offer}/${item.as.lang}`}" inside new campaign.`
              });
            } catch (err) {
              if (newAsId) await rollbackEmptyAdSet(acct, newAsId).catch(() => {});
              acctStats.errors++;
              summary.errors.push(`${acctName} | ${campName} | ${item.as.offer}/${item.as.lang}: ${err.message}`);
              logSheetActivity({
                user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: campName,
                adset: item.as.asName || `${item.as.offer}/${item.as.lang}`,
                action: 'SHEET_ADSET_FAILED', status: 'FAILED', error: err.message
              });
            }
          }

          if (!setsMadeHere) {
            await rollbackEmptyCampaign(acct, newCampId).catch(() => {});
          } else {
            acctStats.campaignsCreated++;
            summary.campaignsCreated++;
            onLog(`✅ [${acctName}] Created missing campaign "${campName}" (${setsMadeHere} ad set(s)).`, 'success');
            logSheetActivity({
              user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: campName,
              targetId: String(newCampId), action: 'SHEET_CAMPAIGN_CREATED', status: 'SUCCESS',
              change: `${setsMadeHere} set(s)`,
              detail: `Created campaign "${campName}" (${setsMadeHere} ad set(s)).`
            });
          }
          continue;
        }

        // Campaign ALREADY exists -> inspect ad sets & ads and fix gaps / trim to cap
        const campId = String(existingCamp.id);
        const campProd = /^mt\b|\bmt\b/i.test(campName) ? 'MT' : (camp.product || 'AT');
        const campIsCbo = !!(Number(existingCamp.daily_budget || 0) > 0 || Number(existingCamp.lifetime_budget || 0) > 0);
        const [liveAdsets, liveAds] = await Promise.all([
          collectAllMeta(`/${campId}/adsets?fields=id,name,status,effective_status,created_time,targeting,attribution_spec,promoted_object,billing_event,optimization_goal,daily_budget,bid_strategy,bid_amount,bid_constraints&limit=200`, acct.token, { accountName: acctName, shouldStop }),
          collectAllMeta(`/${campId}/ads?fields=id,name,adset_id,status,created_time&limit=500`, acct.token, { accountName: acctName, shouldStop })
        ]);
        const templateAs = liveAdsets.find(x => x.effective_status === 'ACTIVE' && x.targeting)
          || liveAdsets.find(x => x.status === 'ACTIVE' && x.targeting)
          || liveAdsets.find(x => x.targeting)
          || liveAdsets[0]
          || null;
        const adsByAs = new Map();
        for (const ad of liveAds) {
          if (!adsByAs.has(ad.adset_id)) adsByAs.set(ad.adset_id, []);
          adsByAs.get(ad.adset_id).push(ad);
        }

        let needTargetGeo = null;
        for (const as of (camp.adsets || [])) {
          if (shouldStop()) break;
          const product = as.product || camp.product || 'AT';
          const targetCap = Math.max(1, Math.min(50, parseInt(as.adsCount, 10) || 6));

          // Backend rule: if an ad set for this Root/Lang/Product was ALREADY launched today (IST), skip it cleanly.
          const launchedTodaySet = liveAdsets.find(x => {
            if (!x || x.status === 'DELETED' || x.effective_status === 'DELETED' || x.effective_status === 'ARCHIVED') return false;
            if (!isCreatedTodayIst(x.created_time, todayYmd)) return false;
            return adsetMatchesSheetRow(x.name, { product, offer: as.offer, lang: as.lang, campProduct: campProd });
          });
          if (launchedTodaySet) {
            acctStats.skippedToday++;
            summary.skippedAlreadyLaunchedToday++;
            onLog(`⏭️ [${acctName}] Skipped "${campName}" › "${launchedTodaySet.name}" (${launchedTodaySet.id}) — already launched today.`, 'info');
            logSheetActivity({
              user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: campName,
              adset: as.asName || `${as.offer}/${as.lang}`, targetId: String(launchedTodaySet.id),
              action: 'SHEET_ADSET_SKIPPED_TODAY', status: 'INFO',
              detail: `Skipped "${as.offer}/${as.lang}" — already launched today (${launchedTodaySet.name}, ${launchedTodaySet.status}).`
            });
            continue;
          }

          const wantedNums = parseAdNumbersList(as.driveAdNumbers);
          if (!wantedNums.length) {
            summary.blankAdNumberRows.push({ account: acctName, campName, offer: as.offer, lang: as.lang });
          }

          const drv = await getDriveFiles(product, as.offer, as.lang);
          const drvByNum = new Map(drv.files.map(f => [f.num, f]));
          if (wantedNums.length) {
            const missingInDrv = wantedNums.filter(n => !drvByNum.has(n));
            if (missingInDrv.length) {
              summary.missingAdNumbersInDrive.push({ account: acctName, campName, offer: as.offer, lang: as.lang, missingNums: missingInDrv });
            }
          }

          const matchedAs = liveAdsets.find(x => {
            if (x.status !== 'ACTIVE' && x.effective_status !== 'ACTIVE') return false;
            return adsetMatchesSheetRow(x.name, { product, offer: as.offer, lang: as.lang, campProduct: campProd });
          });

          if (!matchedAs) {
            // Missing Ad Set in existing campaign -> create if Drive or Top Ads available
            const plan = await planDriveGroups(acct, {
              product,
              offer: as.offer,
              lang: as.lang,
              count: wantedNums.length ? Math.min(targetCap, wantedNums.length) : targetCap,
              driveStartNum: as.driveStartNum || 1,
              explicitAdNumbers: wantedNums
            });
            const chosenGroups = (plan.groups || []).slice(0, targetCap);
            if (!chosenGroups.length) {
              acctStats.skippedEmpty++;
              summary.emptyDriveSkipped.push({ account: acctName, campName, offer: as.offer, lang: as.lang, reason: plan.reason || drv.reason || 'Empty Drive folder' });
              continue;
            }
            const hasTemplateTargeting = !!(templateAs && templateAs.targeting && typeof templateAs.targeting === 'object');
            if (!hasTemplateTargeting && !needTargetGeo) {
              needTargetGeo = await Promise.all([
                resolveGeo(camp.state, acct.token),
                resolveExcludeGeo(camp.excludeState, acct.token, camp.state),
                camp.ig && !/broad/i.test(camp.ig) ? resolveIGTargeting(camp.ig, acct.token, acct.id) : Promise.resolve(null)
              ]);
            }
            let newAsId = null;
            try {
              await waitForHeadroom(acctName, shouldStop);
              const wantIgBlank = (typeof as.igBlank === 'boolean') ? as.igBlank : !!camp.igBlank;
              const wantIgName = String(as.ig || camp.ig || '').trim();
              let clonedTargeting = hasTemplateTargeting ? JSON.parse(JSON.stringify(templateAs.targeting)) : undefined;
              if (clonedTargeting && !wantIgBlank && wantIgName) {
                const isExplicitPreset = (st.igPresets || []).some(p => p && String(p.name || '').toLowerCase() === wantIgName.toLowerCase());
                if (/^broad/i.test(wantIgName)) {
                  delete clonedTargeting.flexible_spec;
                } else if (isExplicitPreset) {
                  const explicitIgTgt = await resolveIGTargeting(wantIgName, acct.token, acct.id).catch(() => null);
                  if (explicitIgTgt && explicitIgTgt.flexible_spec) {
                    clonedTargeting.flexible_spec = explicitIgTgt.flexible_spec;
                  }
                }
              }
              const inheritedOptGoal = (templateAs && templateAs.optimization_goal)
                ? (camp.goal === 'ROAS' ? 'VALUE' : (templateAs.optimization_goal === 'VALUE' ? 'OFFSITE_CONVERSIONS' : templateAs.optimization_goal))
                : undefined;
              const useInheritedAttr = (typeof as.attrBlank === 'boolean' ? as.attrBlank : !!camp.attrBlank) || existingOnly;
              const subSpec = {
                ...camp,
                ...as,
                accountName: acctName,
                product,
                adsCount: chosenGroups.length,
                destUrl: effectiveDestUrl(acct, camp.destUrl, product),
                launchStatus: effCampStatus,
                budgetMode: campIsCbo ? 'CBO' : (camp.budgetMode || 'ABO'),
                placements: hasTemplateTargeting ? 'Inherit' : camp.placements,
                _customTargeting: clonedTargeting,
                _customAttributionSpec: (useInheritedAttr && templateAs && Array.isArray(templateAs.attribution_spec) && templateAs.attribution_spec.length)
                  ? templateAs.attribution_spec
                  : undefined,
                _customPromotedObject: (templateAs && templateAs.promoted_object && typeof templateAs.promoted_object === 'object')
                  ? templateAs.promoted_object
                  : undefined,
                _customBillingEvent: (templateAs && templateAs.billing_event) ? templateAs.billing_event : undefined,
                _customOptimizationGoal: inheritedOptGoal,
                _preResolvedGeo: needTargetGeo ? needTargetGeo[0] : undefined,
                _preResolvedExcludeGeo: needTargetGeo ? needTargetGeo[1] : undefined,
                _preResolvedIG: needTargetGeo ? needTargetGeo[2] : undefined,
                _preResolvedGroups: chosenGroups,
                _wrapResets: plan.wrapResets || [],
                _hasVideo: adSetHasVideoMedia(chosenGroups)
              };
              if (hasTemplateTargeting) {
                const tplStateLabel = (templateAs.effective_status === 'ACTIVE' || templateAs.status === 'ACTIVE') ? 'LIVE' : 'PAUSED';
                onLog(`[Sync] Inheriting Geo, IG, Placements, Attribution & Pixel from ${tplStateLabel} Ad Set "${templateAs.name}" (${templateAs.id}) into ${as.asName || as.root} (Sheet Budget=${subSpec.budget || (campIsCbo ? 'CBO' : 0)}, Bid=${subSpec.goal === 'ROAS' ? subSpec.minRoas + 'x' : subSpec.bid})`, 'info');
              }
              newAsId = await createAdSet(acct, subSpec, campId);
              const ids = await createAdsForAdSet(acct, subSpec, newAsId, () => {}, shouldStop, uploadCache);
              acctStats.adsetsCreated++;
              summary.adsetsCreated++;
              acctStats.adsPushed += (ids || []).length;
              summary.adsPushed += (ids || []).length;
              onLog(`✅ [${acctName}] Added missing Ad Set "${as.asName || `${as.offer}/${as.lang}`}" to "${campName}" (${(ids || []).length} ads).`, 'success');
              logSheetActivity({
                user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: campName,
                adset: as.asName || `${as.offer}/${as.lang}`, targetId: String(newAsId),
                action: 'SHEET_ADSET_CREATED', status: 'SUCCESS',
                change: `${(ids || []).length} ad(s)`,
                detail: `Added Ad Set to existing campaign "${campName}" (${campId}).`
              });
            } catch (err) {
              if (newAsId) await rollbackEmptyAdSet(acct, newAsId).catch(() => {});
              acctStats.errors++;
              summary.errors.push(`${acctName} | ${campName} | ${as.offer}/${as.lang}: ${err.message}`);
              logSheetActivity({
                user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: campName,
                adset: as.asName || `${as.offer}/${as.lang}`, targetId: campId,
                action: 'SHEET_ADSET_FAILED', status: 'FAILED', error: err.message
              });
            }
            continue;
          }

          // Existing Ad Set -> push missing Ad # OR top up < targetCap using Top Ads first then Drive, then trim > targetCap
          const curAds = adsByAs.get(matchedAs.id) || [];
          const adSummary = summarizeCurAdsByProd(curAds);
          const activeAds = curAds.filter(a => a.status === 'ACTIVE');
          const activeNumsPresent = adSummary.activeNums;
          const pausedByNum = adSummary.pausedByNum;
          const cachedTop = queryCachedTopAds({ product, offer: as.offer, lang: as.lang, maxCpt: as.maxCpt || 250, includeBackups: true, backupCpt: 350, minBackupSales: 1 });
          const cachedNums = cachedTop.map(x => Number(x.num) || adNumberFromName(x.adName)).filter(n => n > 0);
          const preferredNums = wantedNums.length ? wantedNums : cachedNums;

          let reactivatedCount = 0;
          let pushNums = [];
          let resolvedGroups = [];
          let wrapResets = [];
          if (wantedNums.length) {
            const wantTarget = wantedNums.filter(n => drvByNum.has(n)).slice(0, targetCap);
            for (const n of wantTarget) {
              if (activeNumsPresent.has(n)) continue;
              if (pausedByNum.has(n)) {
                const pa = pausedByNum.get(n);
                const r = await metaRequest(`/${pa.id}`, 'POST', { status: 'ACTIVE' }, acct.token, 1, { accountName: acctName, shouldStop }).catch(() => null);
                if (r && r.success) {
                  activeNumsPresent.add(n);
                  reactivatedCount++;
                  acctStats.adsPushed++;
                  summary.adsPushed++;
                  continue;
                }
              }
              pushNums.push(n);
            }
            if (pushNums.length) {
              const pPlan = await planDriveGroups(acct, {
                product,
                offer: as.offer,
                lang: as.lang,
                count: pushNums.length,
                explicitAdNumbers: pushNums,
                adsetId: matchedAs.id,
                liveByProd: adSummary.activeByProd,
                anyByProd: adSummary.allByProd,
                targetTotal: targetCap
              });
              resolvedGroups = (pPlan.groups || []).slice(0, pushNums.length);
              wrapResets = pPlan.wrapResets || [];
            }
          } else if (activeAds.length < targetCap && drv.files.length > activeAds.length) {
            const need = Math.min(targetCap, drv.files.length) - activeAds.length;
            const pPlan = await planDriveGroups(acct, {
              product,
              offer: as.offer,
              lang: as.lang,
              count: need,
              driveStartNum: as.driveStartNum || 1,
              adsetId: matchedAs.id,
              liveByProd: adSummary.activeByProd,
              anyByProd: adSummary.allByProd,
              targetTotal: targetCap
            });
            resolvedGroups = (pPlan.groups || []).slice(0, need);
            wrapResets = pPlan.wrapResets || [];
            pushNums = resolvedGroups.map(g => g.num);
          }

          if (resolvedGroups.length) {
            const subSpec = {
              accountName: acctName,
              product,
              offer: as.offer,
              lang: as.lang,
              adsCount: resolvedGroups.length,
              driveStartNum: 1,
              driveAdNumbers: pushNums,
              mediaSource: 'drive',
              partnership: camp.partnership || 'Auto',
              destUrl: effectiveDestUrl(acct, camp.destUrl, product),
              launchStatus: effCampStatus,
              asName: matchedAs.name,
              _preResolvedGroups: resolvedGroups,
              _wrapResets: wrapResets
            };
            for (let attempt = 1; attempt <= 2; attempt++) {
              try {
                await waitForHeadroom(acctName, shouldStop);
                const ids = await createAdsForAdSet(acct, subSpec, matchedAs.id, () => {}, shouldStop, uploadCache);
                acctStats.adsPushed += (ids || []).length;
                summary.adsPushed += (ids || []).length;
                logSheetActivity({
                  user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: campName,
                  adset: matchedAs.name, targetId: String(matchedAs.id),
                  action: 'SHEET_ADS_PUSHED', status: 'SUCCESS',
                  change: `+${(ids || []).length} ad(s)`,
                  detail: `Pushed ${(ids || []).length} ad(s) [#${pushNums.join(',')}] into existing Ad Set.`
                });
                break;
              } catch (err) {
                if (/1359036|too many adgroups/i.test(err.message || '') && attempt === 1) {
                  await freeAccountQuotaWithLock(acct, 20);
                  continue;
                }
                acctStats.errors++;
                summary.errors.push(`${acctName} | ${campName} | ${matchedAs.name}: ${err.message}`);
                logSheetActivity({
                  user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: campName,
                  adset: matchedAs.name, targetId: String(matchedAs.id),
                  action: 'SHEET_ADS_FAILED', status: 'FAILED', error: err.message
                });
                break;
              }
            }
          }

          const finalProjectedActive = activeAds.length + reactivatedCount + pushNums.length;
          if (finalProjectedActive > targetCap) {
            await waitForHeadroom(acctName, shouldStop);
            const trimmed = await trimAdsetActiveAdsToCap(acct, matchedAs.id, targetCap, preferredNums, shouldStop).catch(() => ({ pausedCount: 0 }));
            if (trimmed.pausedCount > 0) {
              acctStats.adsPaused += trimmed.pausedCount;
              summary.adsPaused += trimmed.pausedCount;
            }
          }
        }

        // Reconcile matching stagedQueue warning/interrupted card to published if present
        const curSt = loadStore();
        const matchQ = (curSt.stagedQueue || []).find(q =>
          String(q.accountName || '').toUpperCase() === acctName
          && String(q.campName || '').trim().toLowerCase() === campName.toLowerCase()
          && q.status !== 'published'
        );
        if (matchQ) {
          updateQueueItemPatch(matchQ.uid, {
            status: 'published',
            statusText: `Published (Synced · max ${camp.adsets?.[0]?.adsCount || 6} ads/set)`,
            result: { ...(matchQ.result || {}), ok: true, campaignId: campId, campaignName: campName }
          });
        }
      }

      onLog(`✅ [${acctName}] Sheet Sync done: ${acctStats.campaignsCreated} new camp(s), ${acctStats.adsetsCreated} missing ad set(s) created, ${acctStats.adsPushed} ads pushed, ${acctStats.adsPaused} extra ads paused, ${acctStats.skippedToday} already launched today skipped.`, 'success');
      appendTeamActivity({
        user: userName,
        module: 'Sheet Sync',
        account: acctName,
        summary: `Synced ${acctStats.campaignsChecked} camp(s): +${acctStats.adsetsCreated} sets, +${acctStats.adsPushed} ads, -${acctStats.adsPaused} extras`
      });
    } finally {
      releaseAccountLock(acctName, jobId);
    }
  }));

  appendLaunchLog({
    user: userName,
    account: Array.from(byAcct.keys()).join(','),
    stage: 'SHEET_SYNC_DONE',
    status: summary.errors.length ? 'warning' : 'success',
    detail: `Sheet Sync complete: ${summary.campaignsChecked} checked, ${summary.campaignsCreated} new camp(s), ${summary.adsetsCreated} ad set(s) created, ${summary.adsPushed} ads pushed, ${summary.adsPaused} extras paused, ${summary.skippedAlreadyLaunchedToday} launched-today skipped (${summary.emptyDriveSkipped.length} Drive-empty skipped).`
  });
  logSheetActivity({
    user: userName,
    jobId,
    sheetTitle: srcLabel,
    account: Array.from(byAcct.keys()).join(','),
    action: existingOnly ? 'SHEET_EXISTING_ADSET_DONE' : 'SHEET_SYNC_DONE',
    status: summary.errors.length ? 'WARNING' : 'SUCCESS',
    change: `+${summary.campaignsCreated} camp · +${summary.adsetsCreated} sets · +${summary.adsPushed} ads · ⏭${summary.skippedAlreadyLaunchedToday} today`,
    detail: `${summary.campaignsChecked} checked, ${summary.campaignsCreated} camp created, ${summary.adsetsCreated} ad set(s) created, ${summary.adsPushed} ads pushed, ${summary.adsPaused} paused, ${summary.skippedAlreadyLaunchedToday} already-launched-today skipped, ${summary.errors.length} error(s).`
  });

  return { ok: true, ...summary };
}

/**
 * Push additional Ads (by Ad #, Start #, or Top Ads) directly into existing Meta Ad Sets
 * without creating new campaigns or ad sets and without duplicating already-active ad numbers.
 */
async function pushAdsIntoExistingAdSets({
  campaigns = [],
  launchStatus = 'ACTIVE',
  userName = 'Team',
  jobId = '',
  sheetTitle = '',
  onLog = () => {}
} = {}) {
  const st = loadStore();
  const shouldStop = () => isJobStopped(jobId);
  const srcLabel = sheetTitle || 'Sheet (Push Ads)';

  const byAcct = new Map();
  for (const c of campaigns) {
    const aName = String(c.accountName || '').toUpperCase();
    if (!aName || !st.accounts[aName]) continue;
    if (!byAcct.has(aName)) byAcct.set(aName, []);
    byAcct.get(aName).push(c);
  }

  const { getDriveFiles, planDriveGroups } = createSheetDriveHelper();

  const summary = {
    adsetsChecked: 0,
    adsPushed: 0,
    reactivated: 0,
    skippedAlreadyActive: 0,
    emptyDriveSkipped: [],
    errors: []
  };

  await runBoundedPool(Array.from(byAcct.keys()), 4, async (acctName) => {
    if (shouldStop()) return;
    const acct = st.accounts[acctName];
    const campList = byAcct.get(acctName) || [];
    const uploadCache = new Map();
    const acctStats = { checked: 0, pushed: 0, reactivated: 0, errors: 0 };

    const acq = await waitForAccountLock(
      acctName,
      { jobId, task: 'Sheet Ads Push', owner: userName, holder: userName, detail: `${campList.length} camp(s)` },
      {
        shouldStop,
        maxWaitMs: 30 * 60 * 1000,
        onWait: (lk, waitedSec) => {
          onLog(`⏳ [${acctName}] Account busy (${(lk && lk.task) || 'another task'} by ${(lk && lk.holder) || 'team'}) — waiting in queue (${waitedSec}s)...`, 'info');
        }
      }
    );
    if (!acq.ok) {
      const lockMsg = `${acctName}: ${acq.error || 'Account busy with another task.'}`;
      summary.errors.push(lockMsg);
      onLog(`⚠️ [${acctName}] Skipped — ${acq.error || 'Account busy with another task.'}`, 'warn');
      logSheetActivity({
        user: userName, jobId, sheetTitle: srcLabel, account: acctName,
        action: 'SHEET_ACCOUNT_LOCKED', status: 'FAILED', error: lockMsg
      });
      return;
    }
    try {
      await waitForHeadroom(acctName, shouldStop);
      const normKey = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
      let liveCamps = null;
      const campAdsetsCache = new Map();

      const ensureLiveCamps = async () => {
        if (!liveCamps) {
          liveCamps = await collectAllMeta(`/${acct.id}/campaigns?fields=id,name,status,effective_status&limit=200`, acct.token, { accountName: acctName, shouldStop });
        }
        return liveCamps;
      };

      for (const camp of campList) {
        if (shouldStop()) break;
        const campName = String(camp.campName || '').trim();
        const campExplicitId = String(camp.campaignId || '').trim();
        const effCampStatus = launchStatus === 'SHEET' ? (camp.launchStatus || 'ACTIVE') : launchStatus;
        const destUrl = effectiveDestUrl(acct, camp.destUrl, camp.product || 'AT');

        for (const as of (camp.adsets || [])) {
          if (shouldStop()) break;
          acctStats.checked++;
          summary.adsetsChecked++;

          const product = as.product || camp.product || 'AT';
          const targetCap = Math.max(1, Math.min(50, parseInt(as.adsCount, 10) || 6));
          const wantedNums = parseAdNumbersList(as.driveAdNumbers);
          const explicitAsId = String(as.adsetId || camp.adsetId || '').trim();
          const explicitAsCampId = String(as.campaignId || campExplicitId || '').trim();

          let targetAdset = null;
          let resolvedCampName = campName;
          if (explicitAsId) {
            const asInfo = await metaRequest(`/${explicitAsId}?fields=id,name,campaign_id,status,effective_status,campaign{id,name}`, 'GET', null, acct.token, 1, { accountName: acctName, shouldStop }).catch(() => null);
            if (asInfo && asInfo.id) {
              targetAdset = asInfo;
              if (asInfo.campaign && asInfo.campaign.name) resolvedCampName = asInfo.campaign.name;
            }
          }

          if (!targetAdset) {
            const list = await ensureLiveCamps();
            const foundCamp = (explicitAsCampId && list.find(c => String(c.id) === explicitAsCampId))
              || list.find(c => normKey(c.name) === normKey(campName) && c.status === 'ACTIVE')
              || list.find(c => normKey(c.name) === normKey(campName))
              || null;
            if (foundCamp) {
              resolvedCampName = foundCamp.name || resolvedCampName;
              const cid = String(foundCamp.id);
              if (!campAdsetsCache.has(cid)) {
                const sets = await collectAllMeta(`/${cid}/adsets?fields=id,name,status,effective_status&limit=200`, acct.token, { accountName: acctName, shouldStop });
                campAdsetsCache.set(cid, sets);
              }
              const sets = campAdsetsCache.get(cid) || [];
              const wantName = normKey(as.asName || '');
              const wantOffer = String(as.offer || '').toLowerCase();
              const wantLang = String(as.lang || '').toLowerCase();
              targetAdset = (wantName && (sets.find(x => normKey(x.name) === wantName && x.status === 'ACTIVE') || sets.find(x => normKey(x.name) === wantName)))
                || sets.find(x => (x.status === 'ACTIVE' || x.effective_status === 'ACTIVE') && normKey(x.name).includes(wantOffer) && (!wantLang || normKey(x.name).includes(wantLang)))
                || sets.find(x => normKey(x.name).includes(wantOffer) && (!wantLang || normKey(x.name).includes(wantLang)))
                || null;
            }
          }

          if (!targetAdset) {
            const missMsg = `${acctName} | ${resolvedCampName || explicitAsCampId} | ${as.asName || `${as.offer}/${as.lang}`}: Existing Ad Set not found (Ad Set ID: ${explicitAsId || 'none'}) — skipped.`;
            acctStats.errors++;
            summary.errors.push(missMsg);
            onLog(`⚠️ [${acctName}] ${missMsg}`, 'warn');
            continue;
          }

          const drv = await getDriveFiles(product, as.offer, as.lang);
          if (!drv.files.length) {
            summary.emptyDriveSkipped.push({ account: acctName, campName: resolvedCampName, offer: as.offer, lang: as.lang, reason: drv.reason || 'Empty Drive folder' });
            onLog(`⚠️ [${acctName}] Empty Drive folder for ${product}/${as.offer}/${as.lang} — skipped.`, 'warn');
            continue;
          }
          const drvByNum = new Map(drv.files.map(f => [f.num, f]));

          const curAds = await collectAllMeta(`/${targetAdset.id}/ads?fields=id,name,status,created_time&limit=200`, acct.token, { accountName: acctName, shouldStop });
          const adSummary = summarizeCurAdsByProd(curAds);
          const activeNumsPresent = adSummary.activeNums;
          const pausedByNum = adSummary.pausedByNum;

          const pushNums = [];
          let resolvedGroups = [];
          let wrapResets = [];
          if (wantedNums.length) {
            for (const n of wantedNums.slice(0, targetCap)) {
              if (!drvByNum.has(n)) continue;
              if (activeNumsPresent.has(n)) {
                summary.skippedAlreadyActive++;
                continue;
              }
              if (pausedByNum.has(n) && effCampStatus === 'ACTIVE') {
                const pa = pausedByNum.get(n);
                const r = await metaRequest(`/${pa.id}`, 'POST', { status: 'ACTIVE' }, acct.token, 1, { accountName: acctName, shouldStop }).catch(() => null);
                if (r && r.success) {
                  activeNumsPresent.add(n);
                  acctStats.reactivated++;
                  summary.reactivated++;
                  acctStats.pushed++;
                  summary.adsPushed++;
                  continue;
                }
              }
              pushNums.push(n);
            }
            if (pushNums.length) {
              const pPlan = await planDriveGroups(acct, {
                product,
                offer: as.offer,
                lang: as.lang,
                count: pushNums.length,
                explicitAdNumbers: pushNums,
                adsetId: targetAdset.id,
                liveByProd: adSummary.activeByProd,
                anyByProd: adSummary.allByProd,
                targetTotal: adSummary.activeCount + pushNums.length
              });
              resolvedGroups = (pPlan.groups || []).slice(0, pushNums.length);
              wrapResets = pPlan.wrapResets || [];
            }
          } else {
            const pPlan = await planDriveGroups(acct, {
              product,
              offer: as.offer,
              lang: as.lang,
              count: targetCap,
              driveStartNum: Math.max(1, parseInt(as.driveStartNum, 10) || 1),
              adsetId: targetAdset.id,
              liveByProd: adSummary.activeByProd,
              anyByProd: adSummary.allByProd,
              targetTotal: adSummary.activeCount + targetCap
            });
            resolvedGroups = (pPlan.groups || []).slice(0, targetCap);
            wrapResets = pPlan.wrapResets || [];
            for (const g of resolvedGroups) pushNums.push(g.num);
          }

          if (!resolvedGroups.length) {
            onLog(`ℹ️ [${acctName}] "${targetAdset.name}" (${targetAdset.id}): requested ads already active or unavailable.`, 'info');
            continue;
          }

          const subSpec = {
            accountName: acctName,
            product,
            offer: as.offer,
            lang: as.lang,
            adsCount: resolvedGroups.length,
            driveStartNum: 1,
            driveAdNumbers: pushNums,
            mediaSource: 'drive',
            partnership: as.partnership || camp.partnership || 'Auto',
            destUrl: effectiveDestUrl(acct, camp.destUrl, product),
            launchStatus: effCampStatus,
            asName: targetAdset.name,
            _preResolvedGroups: resolvedGroups,
            _wrapResets: wrapResets
          };

          for (let attempt = 1; attempt <= 2; attempt++) {
            try {
              await waitForHeadroom(acctName, shouldStop);
              const ids = await createAdsForAdSet(acct, subSpec, targetAdset.id, () => {}, shouldStop, uploadCache);
              const cnt = (ids || []).length;
              acctStats.pushed += cnt;
              summary.adsPushed += cnt;
              onLog(`✅ [${acctName}] Pushed ${cnt} ad(s) [#${pushNums.join(',')}] into "${targetAdset.name}" (${targetAdset.id}).`, 'success');
              logSheetActivity({
                user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: resolvedCampName,
                adset: targetAdset.name, targetId: String(targetAdset.id),
                action: 'SHEET_ADS_PUSHED', status: 'SUCCESS',
                change: `+${cnt} ad(s)`,
                detail: `Pushed [#${pushNums.join(',')}] into "${targetAdset.name}" (${targetAdset.id}).`
              });
              break;
            } catch (err) {
              if (/1359036|too many adgroups/i.test(err.message || '') && attempt === 1) {
                await freeAccountQuotaWithLock(acct, 20);
                continue;
              }
              acctStats.errors++;
              summary.errors.push(`${acctName} | ${targetAdset.name}: ${err.message}`);
              onLog(`❌ [${acctName}] Failed pushing ads into "${targetAdset.name}": ${err.message}`, 'error');
              logSheetActivity({
                user: userName, jobId, sheetTitle: srcLabel, account: acctName, campaign: resolvedCampName,
                adset: targetAdset.name, targetId: String(targetAdset.id),
                action: 'SHEET_ADS_FAILED', status: 'FAILED', error: err.message
              });
              break;
            }
          }
        }
      }

      onLog(`✅ [${acctName}] Sheet Ads Push done: ${acctStats.checked} ad set(s) checked, ${acctStats.pushed} ads pushed (${acctStats.reactivated} reactivated).`, 'success');
      appendTeamActivity({
        user: userName,
        module: 'Sheet Ads Push',
        account: acctName,
        summary: `Pushed ${acctStats.pushed} ad(s) across ${acctStats.checked} existing ad set(s)`
      });
    } finally {
      releaseAccountLock(acctName, jobId);
    }
  });

  appendLaunchLog({
    user: userName,
    account: Array.from(byAcct.keys()).join(','),
    stage: 'SHEET_ADS_PUSH_DONE',
    status: summary.errors.length ? 'warning' : 'success',
    detail: `Sheet Ads Push complete: ${summary.adsetsChecked} ad set(s) checked, ${summary.adsPushed} ads pushed (${summary.reactivated} reactivated, ${summary.skippedAlreadyActive} already active).`
  });
  logSheetActivity({
    user: userName,
    jobId,
    sheetTitle: srcLabel,
    account: Array.from(byAcct.keys()).join(','),
    action: 'SHEET_ADS_PUSH_DONE',
    status: summary.errors.length ? 'WARNING' : 'SUCCESS',
    change: `+${summary.adsPushed} ads · ${summary.reactivated} reactivated`,
    detail: `Checked ${summary.adsetsChecked} ad set(s), pushed ${summary.adsPushed} ads (${summary.reactivated} reactivated, ${summary.skippedAlreadyActive} already active, ${summary.errors.length} error(s)).`
  });

  return { ok: true, ...summary };
}

module.exports = {
  syncSheetCampaigns,
  pushAdsIntoExistingAdSets,
  todayIstYmd,
  isCreatedTodayIst,
  normalizeMatchText,
  adsetMatchesSheetRow
};
