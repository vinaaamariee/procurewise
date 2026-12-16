CREATE TABLE IF NOT EXISTS "procurewise"."notifications" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" integer NOT NULL REFERENCES "procurewise"."users"("id") ON DELETE cascade,
  "type" text DEFAULT 'info' NOT NULL,
  "title" text NOT NULL,
  "message" text NOT NULL,
  "link_url" text,
  "is_read" boolean DEFAULT false NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "notifications_user_created_idx"
  ON "procurewise"."notifications" ("user_id", "created_at");

CREATE INDEX IF NOT EXISTS "notifications_user_read_idx"
  ON "procurewise"."notifications" ("user_id", "is_read");

-- Enable Supabase Realtime postgres_changes on procurewise.notifications if publication exists
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'procurewise'
        AND tablename = 'notifications'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE "procurewise"."notifications";
    END IF;
  END IF;
END $$;
