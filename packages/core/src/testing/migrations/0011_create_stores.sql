-- skelacms migration 0011
-- from: v1:sha256:ac607442ceb5c0ffc6dbb0f713e93e13b2e7a7e378b4b933f85c77019a9fb696
-- to:   v1:sha256:1f156bb2316788e9706b3cb65f710abfa2a964f1c65ea8fdf2373563819bc809

CREATE TABLE "content"."stores" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_created_at" timestamp(3) with time zone NOT NULL,
  "_created_by" uuid,
  "_updated_at" timestamp(3) with time zone NOT NULL,
  "_updated_by" uuid,
  "_version" integer NOT NULL,
  "city" text,
  "contact" text,
  "name" text,
  CONSTRAINT "col_tpykf9ig_fld_4rwefeir_max_length_check" CHECK (pg_catalog.char_length("name") <= 100),
  CONSTRAINT "col_tpykf9ig_fld_4rwefeir_not_empty_check" CHECK ("name" <> ''),
  CONSTRAINT "col_tpykf9ig_fld_5tgzptt3_max_length_check" CHECK (pg_catalog.char_length("contact") <= 200),
  CONSTRAINT "col_tpykf9ig_fld_5tgzptt3_not_empty_check" CHECK ("contact" <> ''),
  CONSTRAINT "col_tpykf9ig_fld_jj6th42q_max_length_check" CHECK (pg_catalog.char_length("city") <= 100),
  CONSTRAINT "col_tpykf9ig_fld_jj6th42q_not_empty_check" CHECK ("city" <> ''),
  CONSTRAINT "col_tpykf9ig_pk" PRIMARY KEY ("id")
);

CREATE INDEX "col_tpykf9ig_created_at_idx" ON "content"."stores" ("_created_at", "id");

CREATE INDEX "col_tpykf9ig_updated_at_idx" ON "content"."stores" ("_updated_at", "id");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."stores" TO {{skelacms:admin}};

CREATE TABLE "content"."stores__locales" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_document_id" uuid NOT NULL,
  "_locale" text NOT NULL,
  "briefing" text,
  "hours" text,
  CONSTRAINT "col_tpykf9ig_fld_3jgm75g3_not_empty_check" CHECK ("briefing" <> ''),
  CONSTRAINT "col_tpykf9ig_fld_87c7pg92_max_length_check" CHECK (pg_catalog.char_length("hours") <= 200),
  CONSTRAINT "col_tpykf9ig_fld_87c7pg92_not_empty_check" CHECK ("hours" <> ''),
  CONSTRAINT "col_tpykf9ig_locales_document_fk" FOREIGN KEY ("_document_id") REFERENCES "content"."stores" ("id") ON DELETE CASCADE,
  CONSTRAINT "col_tpykf9ig_locales_document_locale_key" UNIQUE ("_document_id", "_locale"),
  CONSTRAINT "col_tpykf9ig_locales_pk" PRIMARY KEY ("id")
);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."stores__locales" TO {{skelacms:admin}};

CREATE VIEW "published"."stores" AS SELECT "id", "_created_at", "_updated_at", "city", "name" FROM "content"."stores";

GRANT SELECT ON TABLE "published"."stores" TO {{skelacms:delivery}};

CREATE VIEW "published"."stores__locales" AS SELECT "_document_id", "_locale", "hours" FROM "content"."stores__locales";

GRANT SELECT ON TABLE "published"."stores__locales" TO {{skelacms:delivery}};
