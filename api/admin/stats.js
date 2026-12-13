import { query } from '../../lib/db.js';
import { requireAdmin } from '../../lib/auth.js';
import { adminJsonResponse } from '../../lib/http.js';
import {
  resolveIstDateRange,
  getIstCalendarBounds,
  formatIstDateKey,
  formatIstParts
} from '../../lib/analytics.js';

const FEATURE_LABELS = {
  cake_opening: 'Interactive Birthday Cake',
  memory_notes: 'Memory Sticky Notes',
  background_music: 'Custom Background Music',
  custom_ending: 'Custom Cinematic Ending',
  custom_cake_message: 'Custom Cake Message',
  custom_letter: 'Personalized Bestie Letter',
  featured_photo: 'Custom Featured Polaroid'
};

function mapCardRow(r) {
  const created = formatIstParts(r.created_at);
  const lastOpened = formatIstParts(r.last_opened_at);
  return {
    cardId: r.card_id,
    createdAt: r.created_at,
    creationDateIst: created.dateIst,
    creationTimeIst: created.timeIst,
    lastOpenedAt: r.last_opened_at,
    lastOpenedIst: lastOpened.dateTimeIst,
    isPublic: Boolean(r.is_public),
    // Strictly never expose or reconstruct private/unlisted access links
    shareUrl: r.is_public && r.share_url ? r.share_url : null,
    memoryPhotoCount: Number(r.memory_photo_count) || 0,
    memoryNoteCount: Number(r.memory_note_count) || 0,
    hasMusic: Boolean(r.has_music),
    featuresUsed: Array.isArray(r.features_used) ? r.features_used : [],
    viewCount: Number(r.view_count) || 0,
    completionCount: Number(r.completion_count) || 0,
    sourceOrigin: r.source_origin || 'studio'
  };
}

export async function GET(request) {
  try {
    const auth = requireAdmin(request);
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const rangeParam = url.searchParams.get('range') || '7d';
    const fromParam = url.searchParams.get('from') || '';
    const toParam = url.searchParams.get('to') || '';

    const { range, start, end } = resolveIstDateRange(rangeParam, fromParam, toParam);
    const { todayStart, weekStart, monthStart } = getIstCalendarBounds();
    const startIso = start.toISOString();
    const endIso = end.toISOString();

    const [
      allTimeRes,
      todayVisitorsRes,
      rangeEventsRes,
      rangeCardsRes,
      cardBoundsRes,
      recentCardsRes,
      retentionRes
    ] = await Promise.all([
      query(
        `SELECT
           COUNT(DISTINCT COALESCE(visitor_id, session_id)) AS total_visitors,
           (SELECT COUNT(*) FROM generated_cards) AS total_cards_all_time
         FROM analytics_events`
      ),
      query(
        `SELECT COUNT(DISTINCT COALESCE(visitor_id, session_id)) AS today_visitors
         FROM analytics_events
         WHERE created_at >= $1`,
        [todayStart.toISOString()]
      ),
      query(
        `SELECT created_at, event_name, session_id, visitor_id, card_id, device_type, browser, traffic_source
         FROM analytics_events
         WHERE created_at >= $1 AND created_at < $2
         ORDER BY created_at ASC`,
        [startIso, endIso]
      ),
      query(
        `SELECT created_at, features_used, memory_photo_count, memory_note_count, has_music
         FROM generated_cards
         WHERE created_at >= $1 AND created_at < $2`,
        [startIso, endIso]
      ),
      query(
        `SELECT
           COALESCE(SUM(CASE WHEN created_at >= $1 THEN 1 ELSE 0 END), 0) AS cards_today,
           COALESCE(SUM(CASE WHEN created_at >= $2 THEN 1 ELSE 0 END), 0) AS cards_week,
           COALESCE(SUM(CASE WHEN created_at >= $3 THEN 1 ELSE 0 END), 0) AS cards_month
         FROM generated_cards`,
        [todayStart.toISOString(), weekStart.toISOString(), monthStart.toISOString()]
      ),
      query(
        `SELECT card_id, created_at, last_opened_at, is_public, share_url,
                memory_photo_count, memory_note_count, has_music, features_used,
                view_count, completion_count, source_origin
         FROM generated_cards
         ORDER BY created_at DESC
         LIMIT 6`
      ),
      query(`SELECT setting_value FROM app_settings WHERE setting_key = 'retention_days'`)
    ]);

    const events = rangeEventsRes.rows;
    const cardsInRange = rangeCardsRes.rows;

    const uniqueVisitorSet = new Set();
    const sessionSet = new Set();
    const eventCounts = {};
    const deviceMap = { mobile: 0, tablet: 0, desktop: 0, unknown: 0 };
    const browserMap = {};
    const sourceMap = {};
    const dailyMap = new Map();

    // Pre-populate daily buckets for 7d/30d/today/yesterday/custom
    if (range !== 'all') {
      const spanDays = Math.min(90, Math.max(1, Math.ceil((end.getTime() - start.getTime()) / (24 * 60 * 60 * 1000))));
      for (let d = 0; d < spanDays; d++) {
        const dt = new Date(start.getTime() + d * 24 * 60 * 60 * 1000);
        const key = formatIstDateKey(dt);
        if (key && !dailyMap.has(key)) {
          dailyMap.set(key, {
            date: key,
            visitorsSet: new Set(),
            pageViews: 0,
            cardViews: 0,
            cardsGenerated: 0
          });
        }
      }
    }

    const sessionEvents = new Map(); // sessionId -> Set(event_name)
    const sessionDevices = new Set();

    let totalPageViews = 0;
    for (const ev of events) {
      const vKey = ev.visitor_id || ev.session_id;
      uniqueVisitorSet.add(vKey);
      sessionSet.add(ev.session_id);

      eventCounts[ev.event_name] = (eventCounts[ev.event_name] || 0) + 1;

      if (!sessionEvents.has(ev.session_id)) {
        sessionEvents.set(ev.session_id, new Set());
      }
      sessionEvents.get(ev.session_id).add(ev.event_name);

      if (ev.event_name === 'website_visited' || ev.event_name === 'studio_opened' || ev.event_name === 'card_opened') {
        totalPageViews++;
      }

      // Count device, browser, and source once per session so multi-event sessions don't skew percentages
      if (!sessionDevices.has(ev.session_id)) {
        sessionDevices.add(ev.session_id);
        const dt = deviceMap[ev.device_type] !== undefined ? ev.device_type : 'unknown';
        deviceMap[dt]++;
        const br = ev.browser || 'Other';
        browserMap[br] = (browserMap[br] || 0) + 1;
        const src = ev.traffic_source || 'Direct';
        sourceMap[src] = (sourceMap[src] || 0) + 1;
      }

      const dayKey = formatIstDateKey(ev.created_at);
      if (dayKey) {
        if (!dailyMap.has(dayKey)) {
          dailyMap.set(dayKey, {
            date: dayKey,
            visitorsSet: new Set(),
            pageViews: 0,
            cardViews: 0,
            cardsGenerated: 0
          });
        }
        const bucket = dailyMap.get(dayKey);
        bucket.visitorsSet.add(vKey);
        if (ev.event_name === 'website_visited' || ev.event_name === 'studio_opened' || ev.event_name === 'card_opened') {
          bucket.pageViews++;
        }
        if (ev.event_name === 'card_opened') {
          bucket.cardViews++;
        }
      }
    }

    // Aggregate daily card generation & feature popularity directly from generated_cards
    const featureCountMap = {};
    for (const c of cardsInRange) {
      const dayKey = formatIstDateKey(c.created_at);
      if (dayKey) {
        if (!dailyMap.has(dayKey)) {
          dailyMap.set(dayKey, {
            date: dayKey,
            visitorsSet: new Set(),
            pageViews: 0,
            cardViews: 0,
            cardsGenerated: 0
          });
        }
        dailyMap.get(dayKey).cardsGenerated++;
      }

      const feats = Array.isArray(c.features_used) ? c.features_used : [];
      const seenFeats = new Set(feats);
      if (c.has_music) seenFeats.add('background_music');
      if (Number(c.memory_note_count) > 0) seenFeats.add('memory_notes');

      for (const f of seenFeats) {
        featureCountMap[f] = (featureCountMap[f] || 0) + 1;
      }
    }

    const dailyTrends = Array.from(dailyMap.values())
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((b) => ({
        date: b.date,
        label: b.date.slice(5),
        visitors: b.visitorsSet.size,
        pageViews: b.pageViews,
        cardViews: b.cardViews,
        cardsGenerated: b.cardsGenerated
      }));

    // Funnel metrics computed by unique sessions achieving each step
    function countSessionsWith(evName) {
      let c = 0;
      for (const s of sessionEvents.values()) {
        if (s.has(evName)) c++;
      }
      return c;
    }

    let studioSessions = 0;
    let studioGeneratedSessions = 0;
    let receiverEntrySessions = 0;
    let receiverCompletedSessions = 0;

    for (const s of sessionEvents.values()) {
      if (s.has('studio_opened')) {
        studioSessions++;
        if (s.has('card_generated')) studioGeneratedSessions++;
      }
      const enteredExp = s.has('card_opened') || s.has('candle_blown');
      if (enteredExp) {
        receiverEntrySessions++;
        if (s.has('experience_completed')) receiverCompletedSessions++;
      }
    }

    const totalCardsGeneratedAllTime = Number(allTimeRes.rows[0]?.total_cards_all_time || 0);
    const totalWebsiteVisitorsAllTime = Number(allTimeRes.rows[0]?.total_visitors || 0);
    const todayVisitors = Number(todayVisitorsRes.rows[0]?.today_visitors || 0);
    const cardsToday = Number(cardBoundsRes.rows[0]?.cards_today || 0);
    const cardsThisWeek = Number(cardBoundsRes.rows[0]?.cards_week || 0);
    const cardsThisMonth = Number(cardBoundsRes.rows[0]?.cards_month || 0);

    const cardConversionRate =
      studioSessions > 0
        ? Math.min(100, Number(((studioGeneratedSessions / studioSessions) * 100).toFixed(1)))
        : 0;
    const experienceCompletionRate =
      receiverEntrySessions > 0
        ? Math.min(100, Number(((receiverCompletedSessions / receiverEntrySessions) * 100).toFixed(1)))
        : 0;

    const rawFunnelSteps = [
      { key: 'card_opened', label: 'Opened Card / Website', count: countSessionsWith('card_opened') || countSessionsWith('website_visited') },
      { key: 'candle_blown', label: 'Candles Blown Out', count: countSessionsWith('candle_blown') },
      { key: 'gift_1_completed', label: 'Gift 1 Completed', count: countSessionsWith('gift_1_completed') },
      { key: 'memories_visited', label: 'Memories Viewed', count: countSessionsWith('memories_visited') },
      { key: 'gift_2_completed', label: 'Gift 2 Completed', count: countSessionsWith('gift_2_completed') },
      { key: 'gift_3_completed', label: 'Gift 3 (Letter) Completed', count: countSessionsWith('gift_3_completed') },
      { key: 'ending_reached', label: 'Cinematic Ending Started', count: countSessionsWith('ending_reached') },
      { key: 'experience_completed', label: 'Full Experience Completed', count: countSessionsWith('experience_completed') }
    ];

    const topFunnelCount = Math.max(1, rawFunnelSteps[0].count);
    const experienceFunnel = rawFunnelSteps.map((step, idx) => {
      const prevCount = idx === 0 ? step.count : Math.max(step.count, rawFunnelSteps[idx - 1].count);
      const dropOffPct =
        idx === 0 || prevCount === 0
          ? 0
          : Math.max(0, Number((((prevCount - step.count) / prevCount) * 100).toFixed(1)));
      return {
        ...step,
        conversionPct: Number(((step.count / topFunnelCount) * 100).toFixed(1)),
        dropOffPct
      };
    });

    const creatorFunnel = [
      { key: 'website_visited', label: 'Website Visited', count: countSessionsWith('website_visited') },
      { key: 'studio_opened', label: 'Studio Opened', count: countSessionsWith('studio_opened') },
      { key: 'card_generated', label: 'Card Generated', count: countSessionsWith('card_generated') },
      { key: 'whatsapp_share_clicked', label: 'WhatsApp Shared', count: countSessionsWith('whatsapp_share_clicked') },
      { key: 'html_downloaded', label: 'HTML Downloaded', count: countSessionsWith('html_downloaded') }
    ];

    const browserDistribution = Object.entries(browserMap)
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));

    const trafficSources = Object.entries(sourceMap)
      .sort((a, b) => b[1] - a[1])
      .map(([name, count]) => ({ name, count }));

    const topFeatures = Object.entries(featureCountMap)
      .sort((a, b) => b[1] - a[1])
      .map(([feature, count]) => ({
        feature,
        label: FEATURE_LABELS[feature] || feature,
        count
      }));

    const retentionDays = Number(retentionRes.rows[0]?.setting_value || 180);

    return adminJsonResponse({
      range: {
        key: range,
        startIso,
        endIso
      },
      kpis: {
        totalWebsiteVisitors: totalWebsiteVisitorsAllTime,
        estimatedUniqueVisitors: uniqueVisitorSet.size,
        sessionsCount: sessionSet.size,
        todayVisitors,
        totalPageViews,
        totalCardsGenerated: totalCardsGeneratedAllTime,
        cardsInRange: cardsInRange.length,
        cardsToday,
        cardsThisWeek,
        cardsThisMonth,
        totalCardViews: eventCounts.card_opened || 0,
        shareClicks: eventCounts.share_clicked || 0,
        whatsappShares: eventCounts.whatsapp_share_clicked || 0,
        htmlDownloads: eventCounts.html_downloaded || 0,
        cardConversionRate,
        experienceCompletionRate
      },
      dailyTrends,
      deviceDistribution: deviceMap,
      browserDistribution,
      trafficSources,
      topFeatures,
      creatorFunnel,
      experienceFunnel,
      eventCounts,
      recentCards: recentCardsRes.rows.map(mapCardRow),
      retentionDays
    });
  } catch (err) {
    console.error('[api/admin/stats] Error:', err);
    return adminJsonResponse({ error: 'Failed to load dashboard statistics' }, 500);
  }
}
