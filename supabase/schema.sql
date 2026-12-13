-- =====================================================================
-- Shinchan Birthday Card Generator — Analytics & Card Metadata Schema
-- Target: PostgreSQL 15+ / Supabase (Free Tier Compatible)
-- Strictly privacy-preserving: ZERO PII, ZERO letters, photos, notes, or audio
-- =====================================================================

CREATE TABLE IF NOT EXISTS generated_cards (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  card_id TEXT NOT NULL UNIQUE CHECK (LENGTH(card_id) BETWEEN 1 AND 80),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_opened_at TIMESTAMPTZ,
  is_public BOOLEAN NOT NULL DEFAULT false,
  is_admin_test BOOLEAN NOT NULL DEFAULT false,
  admin_authorized BOOLEAN NOT NULL DEFAULT false,
  share_url TEXT CHECK (share_url IS NULL OR LENGTH(share_url) <= 500),
  memory_photo_count INTEGER NOT NULL DEFAULT 0 CHECK (memory_photo_count >= 0 AND memory_photo_count <= 20),
  memory_note_count INTEGER NOT NULL DEFAULT 0 CHECK (memory_note_count >= 0 AND memory_note_count <= 20),
  has_music BOOLEAN NOT NULL DEFAULT false,
  features_used TEXT[] NOT NULL DEFAULT '{}',
  view_count BIGINT NOT NULL DEFAULT 0 CHECK (view_count >= 0),
  completion_count BIGINT NOT NULL DEFAULT 0 CHECK (completion_count >= 0),
  source_origin TEXT NOT NULL DEFAULT 'studio' CHECK (LENGTH(source_origin) <= 40)
);

-- Safe idempotent column additions for existing deployments
ALTER TABLE generated_cards ADD COLUMN IF NOT EXISTS is_admin_test BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE generated_cards ADD COLUMN IF NOT EXISTS admin_authorized BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_generated_cards_created_at
  ON generated_cards (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_generated_cards_view_count
  ON generated_cards (view_count DESC);

CREATE INDEX IF NOT EXISTS idx_generated_cards_features_gin
  ON generated_cards USING GIN (features_used);

-- Enforce privacy invariant: personal private/unlisted cards never store a shareable URL;
-- only explicitly public, creator-authorized, or administrator-owned test cards store share_url.
DO $$
BEGIN
  ALTER TABLE generated_cards DROP CONSTRAINT IF EXISTS chk_private_card_no_url;
  ALTER TABLE generated_cards
    ADD CONSTRAINT chk_private_card_no_url
    CHECK (is_public = true OR is_admin_test = true OR admin_authorized = true OR share_url IS NULL);
END $$;

CREATE TABLE IF NOT EXISTS analytics_events (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  event_name TEXT NOT NULL CHECK (
    event_name IN (
      'website_visited',
      'studio_opened',
      'card_generated',
      'card_opened',
      'share_clicked',
      'whatsapp_share_clicked',
      'html_downloaded',
      'candle_blown',
      'gift_1_completed',
      'gift_2_completed',
      'gift_3_completed',
      'memories_visited',
      'ending_reached',
      'experience_completed'
    )
  ),
  session_id TEXT NOT NULL CHECK (LENGTH(session_id) BETWEEN 4 AND 80),
  visitor_id TEXT CHECK (visitor_id IS NULL OR LENGTH(visitor_id) <= 80),
  card_id TEXT CHECK (card_id IS NULL OR LENGTH(card_id) <= 80),
  page_path TEXT NOT NULL DEFAULT '/' CHECK (LENGTH(page_path) <= 120),
  device_type TEXT NOT NULL DEFAULT 'unknown' CHECK (device_type IN ('mobile', 'tablet', 'desktop', 'unknown')),
  browser TEXT NOT NULL DEFAULT 'Other' CHECK (LENGTH(browser) <= 40),
  traffic_source TEXT NOT NULL DEFAULT 'Direct' CHECK (LENGTH(traffic_source) <= 80),
  dedupe_key TEXT UNIQUE
);

CREATE INDEX IF NOT EXISTS idx_analytics_events_created_at
  ON analytics_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_analytics_events_name_created
  ON analytics_events (event_name, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_analytics_events_card_id
  ON analytics_events (card_id)
  WHERE card_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_analytics_events_session
  ON analytics_events (session_id, created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
  rate_key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL DEFAULT 1,
  window_start TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key TEXT PRIMARY KEY,
  setting_value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO app_settings (setting_key, setting_value)
VALUES ('retention_days', '180'::jsonb)
ON CONFLICT (setting_key) DO NOTHING;

-- =====================================================================
-- STRICT ROW LEVEL SECURITY (RLS)
-- Block ALL direct public / anon / authenticated reads, inserts, updates, deletes.
-- Only trusted server-side backend functions (service_role / postgres owner) access tables.
-- =====================================================================
ALTER TABLE generated_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE analytics_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_settings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE generated_cards, analytics_events, rate_limits, app_settings FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE generated_cards, analytics_events, rate_limits, app_settings FROM authenticated;
  END IF;
END $$;
