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
const { queryCachedTopAds, deployTopAdsIntoAdSet, getLastTopAdsScan } = require('./top_ads');
const { adNumberFromName } = require('./analyzer_pusher');
const {
  acquireAccountLock,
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
  onLog = () => {}
} = {}) {
  const st = loadStore();
  const shouldStop = () => isJobStopped(jobId);

  const byAcct = new Map();
  for (const c of campaigns) {
    const aName = String(c.accountName || '').toUpperCase();
    if (!aName || !st.accounts[aName]) continue;
    if (!byAcct.has(aName)) byAcct.set(aName, []);
    byAcct.get(aName).push(c);
  }

  const driveCache = new Map();
  async function getDriveFiles(product, offer, lang) {
    const k = `${product}|${offer}|${lang}`;
    if (!driveCache.has(k)) {
      const p = listFilesInDriveFolder(product, offer, lang, 1)
        .then(res => ({ files: res?.files || [], reason: res?.reason || '' }))
        .catch(err => ({ files: [], reason: err.message || 'Drive lookup error' }));
      driveCache.set(k, p);
    }
    return driveCache.get(k);
  }

  const summary = {
    campaignsChecked: 0,
    campaignsCreated: 0,
    adsetsCreated: 0,
    adsPushed: 0,
    adsPaused: 0,
    emptyDriveSkipped: [],
    missingAdNumbersInDrive: [],
    blankAdNumberRows: [],
    errors: [],
    byAccount: {}
  };

  await Promise.all(Array.from(byAcct.entries()).map(async ([acctName, campList]) => {
    const rawAcct = st.accounts[acctName];
    const acct = { ...rawAcct, name: acctName, id: normalizeActId(rawAcct.id) };
    const acq = acquireAccountLock(acctName, { holder: userName, task: 'Sheet Sync/Fix', detail: `${campList.length} camp(s)`, jobId });
    if (!acq.ok) {
      summary.errors.push(`${acctName}: Account busy with another task.`);
      return;
    }

    const acctStats = { campaignsChecked: 0, campaignsCreated: 0, adsetsCreated: 0, adsPushed: 0, adsPaused: 0, skippedEmpty: 0, errors: 0 };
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
        const destUrl = effectiveDestUrl(acct, camp.destUrl);

        if (!existingCamp) {
          if (existingOnly) {
            const missMsg = `${acctName} | ${campName || explicitCampId}: Existing campaign not found on Meta (ID: ${explicitCampId || 'none'}) — skipped.`;
            acctStats.errors++;
            summary.errors.push(missMsg);
            onLog(`⚠️ [${acctName}] ${missMsg}`, 'warn');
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
            const chosenGroups = wantedNums.length
              ? wantedNums.map(n => drvByNum.get(n)).filter(Boolean).slice(0, targetCap)
              : drv.files.slice(0, targetCap);
            if (wantedNums.length) {
              const missingInDrv = wantedNums.filter(n => !drvByNum.has(n));
              if (missingInDrv.length) {
                summary.missingAdNumbersInDrive.push({ account: acctName, campName, offer: as.offer, lang: as.lang, missingNums: missingInDrv });
              }
            }
            if (!chosenGroups.length) {
              acctStats.skippedEmpty++;
              summary.emptyDriveSkipped.push({ account: acctName, campName, offer: as.offer, lang: as.lang, reason: drv.reason || 'Empty Drive folder' });
              continue;
            }
            validSets.push({ as, product, chosenGroups, targetCap });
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
                destUrl,
                launchStatus: effCampStatus,
                _preResolvedGeo: preGeo,
                _preResolvedExcludeGeo: preExcludeGeo,
                _preResolvedIG: preIG,
                _preResolvedGroups: item.chosenGroups,
                _hasVideo: adSetHasVideoMedia(item.chosenGroups)
              };
              newAsId = await createAdSet(acct, subSpec, newCampId);
              const ids = await createAdsForAdSet(acct, subSpec, newAsId, () => {}, shouldStop, uploadCache);
              setsMadeHere++;
              acctStats.adsetsCreated++;
              summary.adsetsCreated++;
              acctStats.adsPushed += (ids || []).length;
              summary.adsPushed += (ids || []).length;
            } catch (err) {
              if (newAsId) await rollbackEmptyAdSet(acct, newAsId).catch(() => {});
              acctStats.errors++;
              summary.errors.push(`${acctName} | ${campName} | ${item.as.offer}/${item.as.lang}: ${err.message}`);
            }
          }

          if (!setsMadeHere) {
            await rollbackEmptyCampaign(acct, newCampId).catch(() => {});
          } else {
            acctStats.campaignsCreated++;
            summary.campaignsCreated++;
            onLog(`✅ [${acctName}] Created missing campaign "${campName}" (${setsMadeHere} ad set(s)).`, 'success');
          }
          continue;
        }

        // Campaign ALREADY exists -> inspect ad sets & ads and fix gaps / trim to cap
        const campId = String(existingCamp.id);
        const campIsCbo = !!(Number(existingCamp.daily_budget || 0) > 0 || Number(existingCamp.lifetime_budget || 0) > 0);
        const [liveAdsets, liveAds] = await Promise.all([
          collectAllMeta(`/${campId}/adsets?fields=id,name,status,effective_status,targeting,attribution_spec,promoted_object,billing_event,optimization_goal,daily_budget,bid_strategy,bid_amount,bid_constraints&limit=200`, acct.token, { accountName: acctName, shouldStop }),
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
            const xn = String(x.name || '').toLowerCase();
            return xn.includes(String(as.offer || '').toLowerCase()) && (!as.lang || xn.includes(String(as.lang || '').toLowerCase()));
          });

          if (!matchedAs) {
            // Missing Ad Set in existing campaign -> create if Drive or Top Ads available
            const chosenGroups = wantedNums.length
              ? wantedNums.map(n => drvByNum.get(n)).filter(Boolean).slice(0, targetCap)
              : drv.files.slice(0, targetCap);
            if (!chosenGroups.length) {
              acctStats.skippedEmpty++;
              summary.emptyDriveSkipped.push({ account: acctName, campName, offer: as.offer, lang: as.lang, reason: drv.reason || 'Empty Drive folder' });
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
                destUrl,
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
            } catch (err) {
              if (newAsId) await rollbackEmptyAdSet(acct, newAsId).catch(() => {});
              acctStats.errors++;
              summary.errors.push(`${acctName} | ${campName} | ${as.offer}/${as.lang}: ${err.message}`);
            }
            continue;
          }

          // Existing Ad Set -> push missing Ad # OR top up < targetCap using Top Ads first then Drive, then trim > targetCap
          const curAds = adsByAs.get(matchedAs.id) || [];
          const activeAds = curAds.filter(a => a.status === 'ACTIVE');
          const activeNumsPresent = new Set(activeAds.map(a => adNumberFromName(a.name)).filter(n => n != null));
          const pausedByNum = new Map();
          for (const ad of curAds) {
            if (ad.status === 'ACTIVE') continue;
            const n = adNumberFromName(ad.name);
            if (n != null && !pausedByNum.has(n)) pausedByNum.set(n, ad);
          }
          const cachedTop = queryCachedTopAds({ product, offer: as.offer, lang: as.lang, maxCpt: as.maxCpt || 250, includeBackups: true, backupCpt: 350, minBackupSales: 1 });
          const cachedNums = cachedTop.map(x => Number(x.num) || adNumberFromName(x.adName)).filter(n => n > 0);
          const preferredNums = wantedNums.length ? wantedNums : cachedNums;

          let reactivatedCount = 0;
          let pushNums = [];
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
          } else if (activeAds.length < targetCap && drv.files.length > activeAds.length) {
            const need = Math.min(targetCap, drv.files.length) - activeAds.length;
            for (const n of cachedNums) {
              if (pushNums.length >= need) break;
              if (drvByNum.has(n) && !activeNumsPresent.has(n) && !pausedByNum.has(n) && !pushNums.includes(n)) pushNums.push(n);
            }
            for (const f of drv.files) {
              if (pushNums.length >= need) break;
              if (!activeNumsPresent.has(f.num) && !pausedByNum.has(f.num) && !pushNums.includes(f.num)) pushNums.push(f.num);
            }
          }

          if (pushNums.length) {
            const groups = pushNums.map(n => drvByNum.get(n)).filter(Boolean);
            const subSpec = {
              accountName: acctName,
              product,
              offer: as.offer,
              lang: as.lang,
              adsCount: groups.length,
              driveStartNum: 1,
              driveAdNumbers: pushNums,
              mediaSource: 'drive',
              partnership: camp.partnership || 'Auto',
              destUrl,
              launchStatus: effCampStatus,
              asName: matchedAs.name,
              _preResolvedGroups: groups
            };
            for (let attempt = 1; attempt <= 2; attempt++) {
              try {
                await waitForHeadroom(acctName, shouldStop);
                const ids = await createAdsForAdSet(acct, subSpec, matchedAs.id, () => {}, shouldStop, uploadCache);
                acctStats.adsPushed += (ids || []).length;
                summary.adsPushed += (ids || []).length;
                break;
              } catch (err) {
                if (/1359036|too many adgroups/i.test(err.message || '') && attempt === 1) {
                  await freeAccountQuotaWithLock(acct, 20);
                  continue;
                }
                acctStats.errors++;
                summary.errors.push(`${acctName} | ${campName} | ${matchedAs.name}: ${err.message}`);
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

      onLog(`✅ [${acctName}] Sheet Sync done: ${acctStats.campaignsCreated} new camp(s), ${acctStats.adsetsCreated} missing ad set(s) created, ${acctStats.adsPushed} ads pushed, ${acctStats.adsPaused} extra ads paused.`, 'success');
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
    account: Array.from(byAcct.keys()).join(','),
    stage: 'SHEET_SYNC_DONE',
    status: summary.errors.length ? 'warning' : 'success',
    detail: `Sheet Sync complete: ${summary.campaignsChecked} checked, ${summary.campaignsCreated} new camp(s), ${summary.adsetsCreated} ad set(s) created, ${summary.adsPushed} ads pushed, ${summary.adsPaused} extras paused (${summary.emptyDriveSkipped.length} Drive-empty skipped).`
  });

  return { ok: true, ...summary };
}

module.exports = { syncSheetCampaigns };
