-- skelacms migration 0010
-- from: v1:sha256:5beeed63dfc3945e2d30115c05fbbb4391505692146ce5c0295df248e0dd7027
-- to:   v1:sha256:ac607442ceb5c0ffc6dbb0f713e93e13b2e7a7e378b4b933f85c77019a9fb696

CREATE TABLE "content"."subscribers" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_created_at" timestamp(3) with time zone NOT NULL,
  "_created_by" uuid,
  "_updated_at" timestamp(3) with time zone NOT NULL,
  "_updated_by" uuid,
  "_version" integer NOT NULL,
  "email" text,
  "list" text COLLATE pg_catalog."C",
  "name" text,
  "note" text,
  CONSTRAINT "col_9qs3a9df_fld_2q64e4rc_options_check" CHECK ("list" IN ('newsletter', 'partners', 'press')),
  CONSTRAINT "col_9qs3a9df_fld_6cjvkbns_not_empty_check" CHECK ("note" <> ''),
  CONSTRAINT "col_9qs3a9df_fld_95i8any7_max_length_check" CHECK (pg_catalog.char_length("email") <= 200),
  CONSTRAINT "col_9qs3a9df_fld_95i8any7_not_empty_check" CHECK ("email" <> ''),
  CONSTRAINT "col_9qs3a9df_fld_vntnd9yh_max_length_check" CHECK (pg_catalog.char_length("name") <= 100),
  CONSTRAINT "col_9qs3a9df_fld_vntnd9yh_not_empty_check" CHECK ("name" <> ''),
  CONSTRAINT "col_9qs3a9df_pk" PRIMARY KEY ("id")
);

CREATE INDEX "col_9qs3a9df_created_at_idx" ON "content"."subscribers" ("_created_at", "id");

CREATE UNIQUE INDEX "col_9qs3a9df_e35e257850fd_key" ON "content"."subscribers" ("list", "email");

CREATE INDEX "col_9qs3a9df_updated_at_idx" ON "content"."subscribers" ("_updated_at", "id");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."subscribers" TO {{skelacms:admin}};

CREATE TABLE "content"."subscribers__locales" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_document_id" uuid NOT NULL,
  "_locale" text NOT NULL,
  "greeting" text,
  CONSTRAINT "col_9qs3a9df_fld_nhbz27az_max_length_check" CHECK (pg_catalog.char_length("greeting") <= 100),
  CONSTRAINT "col_9qs3a9df_fld_nhbz27az_not_empty_check" CHECK ("greeting" <> ''),
  CONSTRAINT "col_9qs3a9df_locales_document_fk" FOREIGN KEY ("_document_id") REFERENCES "content"."subscribers" ("id") ON DELETE CASCADE,
  CONSTRAINT "col_9qs3a9df_locales_document_locale_key" UNIQUE ("_document_id", "_locale"),
  CONSTRAINT "col_9qs3a9df_locales_pk" PRIMARY KEY ("id")
);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."subscribers__locales" TO {{skelacms:admin}};
