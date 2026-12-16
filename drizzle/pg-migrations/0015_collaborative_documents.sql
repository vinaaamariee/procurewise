CREATE TABLE IF NOT EXISTS "procurewise"."documents" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "title" text DEFAULT 'Untitled Document' NOT NULL,
  "content" jsonb,
  "yjsState" text,
  "createdAt" timestamp DEFAULT now() NOT NULL,
  "updatedAt" timestamp DEFAULT now() NOT NULL
);

CREATE TABLE IF NOT EXISTS "procurewise"."document_versions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "documentId" uuid NOT NULL REFERENCES "procurewise"."documents"("id") ON DELETE cascade,
  "title" text NOT NULL,
  "content" jsonb NOT NULL,
  "label" text,
  "createdAt" timestamp DEFAULT now() NOT NULL
);

CREATE INDEX IF NOT EXISTS "document_versions_document_created_idx"
  ON "procurewise"."document_versions" ("documentId", "createdAt");
