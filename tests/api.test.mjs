import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { newDb } from 'pg-mem';

import { setTestQueryExecutor } from '../lib/db.js';
import { POST as trackPost } from '../api/track.js';
import { POST as loginPost } from '../api/admin/login.js';
import { POST as logoutPost } from '../api/admin/logout.js';
import { GET as meGet } from '../api/admin/me.js';
import { GET as statsGet } from '../api/admin/stats.js';
import { GET as cardsGet } from '../api/admin/cards.js';
import { GET as exportGet } from '../api/admin/export.js';
import { GET as retentionGet, POST as retentionPost } from '../api/admin/retention.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

let memDb;
let adapter;

async function setupDb() {
  memDb = newDb({ autoCreateForeignKeyIndices: true });
  adapter = memDb.adapters.createPg();
  const pool = new adapter.Pool();

  // Execute portable subset of schema (tables, constraints, indexes, settings)
  const ddl = `
    CREATE TABLE generated_cards (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      card_id TEXT NOT NULL UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      last_opened_at TIMESTAMPTZ,
      is_public BOOLEAN NOT NULL DEFAULT false,
      is_admin_test BOOLEAN NOT NULL DEFAULT false,
      admin_authorized BOOLEAN NOT NULL DEFAULT false,
      share_url TEXT,
      memory_photo_count INTEGER NOT NULL DEFAULT 0,
      memory_note_count INTEGER NOT NULL DEFAULT 0,
      has_music BOOLEAN NOT NULL DEFAULT false,
      features_used TEXT[] NOT NULL DEFAULT '{}',
      view_count BIGINT NOT NULL DEFAULT 0,
      completion_count BIGINT NOT NULL DEFAULT 0,
      source_origin TEXT NOT NULL DEFAULT 'studio'
    );

    CREATE TABLE analytics_events (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      event_name TEXT NOT NULL,
      session_id TEXT NOT NULL,
      visitor_id TEXT,
      card_id TEXT,
      page_path TEXT NOT NULL DEFAULT '/',
      device_type TEXT NOT NULL DEFAULT 'unknown',
      browser TEXT NOT NULL DEFAULT 'Other',
      traffic_source TEXT NOT NULL DEFAULT 'Direct',
      dedupe_key TEXT UNIQUE
    );

    CREATE TABLE rate_limits (
      rate_key TEXT PRIMARY KEY,
      hits INTEGER NOT NULL DEFAULT 1,
      window_start TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    CREATE TABLE app_settings (
      setting_key TEXT PRIMARY KEY,
      setting_value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    INSERT INTO app_settings (setting_key, setting_value)
    VALUES ('retention_days', '180'::jsonb);
  `;
  await pool.query(ddl);
  setTestQueryExecutor((text, params) => pool.query(text, params));
  return pool;
}

function makeReq(url, method = 'GET', bodyObj = null, headers = {}) {
  const init = {
    method,
    headers: {
      'user-agent': 'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
      ...headers
    }
  };
  if (bodyObj !== null) {
    init.body = typeof bodyObj === 'string' ? bodyObj : JSON.stringify(bodyObj);
    if (!init.headers['content-type']) init.headers['content-type'] = 'application/json';
  }
  return new Request(url, init);
}

test('Admin Auth, Analytics Tracking, Privacy & Retention E2E', async (t) => {
  process.env.ADMIN_USERNAME = 'admin_test';
  process.env.ADMIN_PASSWORD = 'StrongTestPassword!99';
  process.env.ADMIN_SESSION_SECRET = 'test_hmac_secret_value_32bytes_min';

  const pool = await setupDb();
  let adminCookie = '';

  await t.test('Unauthorized requests to admin APIs return 401', async () => {
    const endpoints = [
      () => meGet(makeReq('http://localhost/api/admin/me')),
      () => statsGet(makeReq('http://localhost/api/admin/stats')),
      () => cardsGet(makeReq('http://localhost/api/admin/cards')),
      () => exportGet(makeReq('http://localhost/api/admin/export')),
      () => retentionGet(makeReq('http://localhost/api/admin/retention')),
      () => retentionPost(makeReq('http://localhost/api/admin/retention', 'POST', { retentionDays: 30 }))
    ];
    for (const call of endpoints) {
      const res = await call();
      assert.equal(res.status, 401);
    }
  });

  await t.test('Invalid login rejected and valid login issues HttpOnly signed cookie', async () => {
    const bad = await loginPost(
      makeReq('http://localhost/api/admin/login', 'POST', { username: 'admin_test', password: 'wrong' })
    );
    assert.equal(bad.status, 401);

    const good = await loginPost(
      makeReq('https://happybirthday16-12-26.vercel.app/api/admin/login', 'POST', {
        username: 'admin_test',
        password: 'StrongTestPassword!99'
      })
    );
    assert.equal(good.status, 200);
    const setCookie = good.headers.get('set-cookie');
    assert.ok(setCookie && setCookie.includes('bday_admin_session='));
    assert.ok(setCookie.includes('HttpOnly'));
    adminCookie = setCookie.split(';')[0];

    const meRes = await meGet(
      makeReq('http://localhost/api/admin/me', 'GET', null, { cookie: adminCookie })
    );
    assert.equal(meRes.status, 200);
    const meData = await meRes.json();
    assert.equal(meData.username, 'admin_test');

    // Tampered cookie rejected
    const tampered = await meGet(
      makeReq('http://localhost/api/admin/me', 'GET', null, { cookie: adminCookie + 'tamper' })
    );
    assert.equal(tampered.status, 401);
  });

  await t.test('Failed card generation does NOT create a card record', async () => {
    const fail1 = await trackPost(
      makeReq('http://localhost/api/track', 'POST', {
        event: 'card_generated',
        sessionId: 'sess_fail_1',
        cardId: 'FAILCARD1',
        success: false
      })
    );
    assert.equal(fail1.status, 400);

    const rows = await pool.query('SELECT * FROM generated_cards');
    assert.equal(rows.rows.length, 0);
  });

  await t.test('Valid unlisted and public card generation, deduplication, and private URL protection', async () => {
    // 1. Unlisted card (should NEVER store shareUrl)
    const genPrivate = await trackPost(
      makeReq('http://localhost/api/track', 'POST', {
        event: 'card_generated',
        sessionId: 'sess_creator_1',
        visitorId: 'vis_1',
        cardId: 'PRIV1234',
        success: true,
        meta: {
          isPublic: false,
          shareUrl: 'https://happybirthday16-12-26.vercel.app/?card=PRIV1234',
          memoryPhotoCount: 5,
          memoryNoteCount: 3,
          hasMusic: true,
          features: ['cake_opening', 'memory_notes', 'background_music']
        }
      })
    );
    assert.equal(genPrivate.status, 200);

    // Duplicate retry of same card_generated does not create 2 records
    const genDup = await trackPost(
      makeReq('http://localhost/api/track', 'POST', {
        event: 'card_generated',
        sessionId: 'sess_creator_1',
        cardId: 'PRIV1234',
        success: true
      })
    );
    assert.equal((await genDup.json()).deduplicated, true);

    // 2. Public card (stores exact generated shareUrl)
    const genPublic = await trackPost(
      makeReq('http://localhost/api/track', 'POST', {
        event: 'card_generated',
        sessionId: 'sess_creator_2',
        visitorId: 'vis_2',
        cardId: 'PUBL5678',
        success: true,
        meta: {
          isPublic: true,
          shareUrl: 'https://happybirthday16-12-26.vercel.app/?card=PUBL5678',
          memoryPhotoCount: 4,
          memoryNoteCount: 0,
          hasMusic: false,
          features: ['cake_opening']
        }
      })
    );
    assert.equal(genPublic.status, 200);

    const cardsRes = await cardsGet(
      makeReq('http://localhost/api/admin/cards?sort=created_at&order=desc', 'GET', null, {
        cookie: adminCookie
      })
    );
    assert.equal(cardsRes.status, 200);
    const cardsData = await cardsRes.json();
    assert.equal(cardsData.items.length, 2);

    const privRow = cardsData.items.find((c) => c.cardId === 'PRIV1234');
    const pubRow = cardsData.items.find((c) => c.cardId === 'PUBL5678');
    assert.equal(privRow.isPublic, false);
    assert.equal(privRow.shareUrl, null, 'Private/unlisted card link MUST NOT be exposed');
    assert.equal(privRow.memoryPhotoCount, 5);
    assert.equal(privRow.memoryNoteCount, 3);
    assert.equal(privRow.hasMusic, true);

    assert.equal(pubRow.isPublic, true);
    assert.equal(pubRow.canAccess, true);
    assert.equal(pubRow.shareUrl, 'https://happybirthday16-12-26.vercel.app/?card=PUBL5678');

    // 3. Creator-authorized administrative access card (isPublic: false, adminAuthorized: true)
    const genAuth = await trackPost(
      makeReq('http://localhost/api/track', 'POST', {
        event: 'card_generated',
        sessionId: 'sess_creator_3',
        visitorId: 'vis_3',
        cardId: 'AUTH9999',
        success: true,
        meta: {
          isPublic: false,
          adminAuthorized: true,
          shareUrl: 'https://happybirthday16-12-26.vercel.app/index.html?card=AUTH9999',
          memoryPhotoCount: 2,
          memoryNoteCount: 1,
          hasMusic: false,
          features: ['cake_opening']
        }
      })
    );
    assert.equal(genAuth.status, 200);

    // 4. Administrator-owned test card generated with active admin session cookie
    const eventsBeforeAdminGen = (await pool.query('SELECT COUNT(*) AS cnt FROM analytics_events')).rows[0].cnt;
    const genAdmin = await trackPost(
      makeReq(
        'http://localhost/api/track',
        'POST',
        {
          event: 'card_generated',
          sessionId: 'sess_admin_gen',
          visitorId: 'vis_admin',
          cardId: 'ADMTEST1',
          success: true,
          meta: {
            isPublic: false,
            shareUrl: 'https://happybirthday16-12-26.vercel.app/index.html?card=ADMTEST1',
            memoryPhotoCount: 5,
            memoryNoteCount: 2,
            hasMusic: true,
            features: ['cake_opening', 'background_music']
          }
        },
        { cookie: adminCookie }
      )
    );
    assert.equal(genAdmin.status, 200);
    const genAdminJson = await genAdmin.json();
    assert.equal(genAdminJson.adminTestCardStored, true);
    const eventsAfterAdminGen = (await pool.query('SELECT COUNT(*) AS cnt FROM analytics_events')).rows[0].cnt;
    assert.equal(eventsAfterAdminGen, eventsBeforeAdminGen, 'Admin test card generation must NOT inflate analytics_events');

    const cardsRes2 = await cardsGet(
      makeReq('http://localhost/api/admin/cards?sort=created_at&order=desc', 'GET', null, {
        cookie: adminCookie
      })
    );
    const cards2Data = await cardsRes2.json();
    const authRow = cards2Data.items.find((c) => c.cardId === 'AUTH9999');
    const admRow = cards2Data.items.find((c) => c.cardId === 'ADMTEST1');

    assert.equal(authRow.adminAuthorized, true);
    assert.equal(authRow.canAccess, true);
    assert.equal(authRow.shareUrl, 'https://happybirthday16-12-26.vercel.app/index.html?card=AUTH9999');

    assert.equal(admRow.isAdminTest, true);
    assert.equal(admRow.canAccess, true);
    assert.equal(admRow.shareUrl, 'https://happybirthday16-12-26.vercel.app/index.html?card=ADMTEST1');
  });

  await t.test('Card views, funnel completion, and admin traffic exclusion', async () => {
    // Public studio & website visits
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'website_visited', sessionId: 'sess_creator_1', visitorId: 'vis_1', pagePath: '/' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'studio_opened', sessionId: 'sess_creator_1', visitorId: 'vis_1', pagePath: '/customize' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'whatsapp_share_clicked', sessionId: 'sess_creator_1', visitorId: 'vis_1', cardId: 'PRIV1234' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'html_downloaded', sessionId: 'sess_creator_1', visitorId: 'vis_1', cardId: 'PRIV1234' }));

    // Receiver views PRIV1234 twice in same session (deduplicated to 1 view!)
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'card_opened', sessionId: 'sess_recv_1', visitorId: 'vis_r1', cardId: 'PRIV1234', source: 'whatsapp' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'card_opened', sessionId: 'sess_recv_1', visitorId: 'vis_r1', cardId: 'PRIV1234', source: 'whatsapp' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'candle_blown', sessionId: 'sess_recv_1', visitorId: 'vis_r1', cardId: 'PRIV1234' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'gift_1_completed', sessionId: 'sess_recv_1', visitorId: 'vis_r1', cardId: 'PRIV1234' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'memories_visited', sessionId: 'sess_recv_1', visitorId: 'vis_r1', cardId: 'PRIV1234' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'gift_2_completed', sessionId: 'sess_recv_1', visitorId: 'vis_r1', cardId: 'PRIV1234' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'gift_3_completed', sessionId: 'sess_recv_1', visitorId: 'vis_r1', cardId: 'PRIV1234' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'ending_reached', sessionId: 'sess_recv_1', visitorId: 'vis_r1', cardId: 'PRIV1234' }));
    await trackPost(makeReq('http://localhost/api/track', 'POST', { event: 'experience_completed', sessionId: 'sess_recv_1', visitorId: 'vis_r1', cardId: 'PRIV1234' }));

    // Admin preview visit MUST be ignored!
    const adminVisit = await trackPost(
      makeReq('http://localhost/api/track', 'POST', {
        event: 'card_opened',
        sessionId: 'sess_admin_preview',
        visitorId: 'vis_admin',
        cardId: 'PRIV1234'
      }, { cookie: adminCookie })
    );
    assert.equal((await adminVisit.json()).skipped, 'admin_session');

    const statsRes = await statsGet(
      makeReq('http://localhost/api/admin/stats?range=7d', 'GET', null, { cookie: adminCookie })
    );
    assert.equal(statsRes.status, 200);
    const stats = await statsRes.json();

    assert.equal(stats.kpis.totalCardsGenerated, 4);
    assert.equal(stats.kpis.totalCardViews, 1);
    assert.equal(stats.kpis.whatsappShares, 1);
    assert.equal(stats.kpis.htmlDownloads, 1);
    assert.equal(stats.kpis.experienceCompletionRate, 100);
    assert.equal(stats.deviceDistribution.mobile, 4); // creator1, creator2, creator3, recv1 (admin excluded!)
  });

  await t.test('Search, sorting, CSV export privacy, and retention purge', async () => {
    const searchRes = await cardsGet(
      makeReq('http://localhost/api/admin/cards?search=PRIV', 'GET', null, { cookie: adminCookie })
    );
    const searchData = await searchRes.json();
    assert.equal(searchData.items.length, 1);
    assert.equal(searchData.items[0].cardId, 'PRIV1234');

    const csvRes = await exportGet(
      makeReq('http://localhost/api/admin/export', 'GET', null, { cookie: adminCookie })
    );
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes('PRIV1234'));
    assert.ok(!csvText.includes('?card=PRIV1234'), 'CSV must never leak private card links');

    // Insert an old event > 400 days ago and verify retention purge removes ONLY expired events
    await pool.query(
      `INSERT INTO analytics_events (created_at, event_name, session_id)
       VALUES ($1, 'website_visited', 'old_sess')`,
      [new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString()]
    );

    const purgeRes = await retentionPost(
      makeReq(
        'http://localhost/api/admin/retention',
        'POST',
        { retentionDays: 90, purgeNow: true },
        { cookie: adminCookie }
      )
    );
    assert.equal(purgeRes.status, 200);
    const purgeData = await purgeRes.json();
    assert.equal(purgeData.retentionDays, 90);
    assert.equal(purgeData.deletedEvents, 1);
  });

  await t.test('Logout clears session cookie cleanly', async () => {
    const outRes = await logoutPost(
      makeReq('http://localhost/api/admin/logout', 'POST', {}, { cookie: adminCookie })
    );
    assert.equal(outRes.status, 200);
    const cleared = outRes.headers.get('set-cookie');
    assert.ok(cleared.includes('Max-Age=0'));
  });

  await t.test('Supabase schema SQL enables RLS, updates constraint, and disables public roles', async () => {
    const schemaSql = await fs.readFile(path.join(rootDir, 'supabase', 'schema.sql'), 'utf8');
    assert.ok(schemaSql.includes('ENABLE ROW LEVEL SECURITY'));
    assert.ok(schemaSql.includes('REVOKE ALL ON TABLE'));
    assert.ok(schemaSql.includes('is_admin_test = true OR admin_authorized = true'));
  });
});
