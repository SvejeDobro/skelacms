-- skelacms migration 0009
-- from: v1:sha256:4660dfa080f7276458fa1fe80fb2a2570208b2825354022ce9b372820b9f7c33
-- to:   v1:sha256:5beeed63dfc3945e2d30115c05fbbb4391505692146ce5c0295df248e0dd7027

CREATE TABLE "content"."samples__locales" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_document_id" uuid NOT NULL,
  "_locale" text NOT NULL,
  "channels" text[] COLLATE pg_catalog."C",
  CONSTRAINT "col_m67jtviq_fld_ifhvtqsc_list_check" CHECK (pg_catalog.cardinality("channels") > 0 AND pg_catalog.array_ndims("channels") = 1 AND pg_catalog.array_lower("channels", 1) = 1),
  CONSTRAINT "col_m67jtviq_fld_ifhvtqsc_options_check" CHECK ("channels" <@ ARRAY['newsletter', 'print', 'web']::text[]),
  CONSTRAINT "col_m67jtviq_locales_document_fk" FOREIGN KEY ("_document_id") REFERENCES "content"."samples" ("id") ON DELETE CASCADE,
  CONSTRAINT "col_m67jtviq_locales_document_locale_key" UNIQUE ("_document_id", "_locale"),
  CONSTRAINT "col_m67jtviq_locales_pk" PRIMARY KEY ("id")
);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."samples__locales" TO {{skelacms:admin}};

CREATE TABLE "published"."samples__locales" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_document_id" uuid NOT NULL,
  "_locale" text NOT NULL,
  "channels" text[] COLLATE pg_catalog."C",
  CONSTRAINT "col_m67jtviq_fld_ifhvtqsc_list_check" CHECK (pg_catalog.cardinality("channels") > 0 AND pg_catalog.array_ndims("channels") = 1 AND pg_catalog.array_lower("channels", 1) = 1),
  CONSTRAINT "col_m67jtviq_fld_ifhvtqsc_options_check" CHECK ("channels" <@ ARRAY['newsletter', 'print', 'web']::text[]),
  CONSTRAINT "col_m67jtviq_locales_document_fk" FOREIGN KEY ("_document_id") REFERENCES "published"."samples" ("id") ON DELETE CASCADE,
  CONSTRAINT "col_m67jtviq_locales_document_locale_key" UNIQUE ("_document_id", "_locale"),
  CONSTRAINT "col_m67jtviq_locales_pk" PRIMARY KEY ("id")
);

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "published"."samples__locales" TO {{skelacms:admin}};

GRANT SELECT ON TABLE "published"."samples__locales" TO {{skelacms:delivery}};

ALTER TABLE "content"."samples" ADD COLUMN "flags" text[] COLLATE pg_catalog."C";

ALTER TABLE "content"."samples" ADD COLUMN "labels" text[] COLLATE pg_catalog."C";

ALTER TABLE "content"."samples" ADD COLUMN "marks" text[] COLLATE pg_catalog."C";

ALTER TABLE "published"."samples" ADD COLUMN "labels" text[] COLLATE pg_catalog."C";

ALTER TABLE "published"."samples" ADD COLUMN "marks" text[] COLLATE pg_catalog."C";

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_jkm3irsw_list_check" CHECK (pg_catalog.cardinality("labels") > 0 AND pg_catalog.array_ndims("labels") = 1 AND pg_catalog.array_lower("labels", 1) = 1);

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_jkm3irsw_options_check" CHECK ("labels" <@ ARRAY['eco', 'new', 'sale']::text[]);

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_mxkhu94e_list_check" CHECK (pg_catalog.cardinality("marks") > 0 AND pg_catalog.array_ndims("marks") = 1 AND pg_catalog.array_lower("marks", 1) = 1);

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_mxkhu94e_options_check" CHECK ("marks" <@ ARRAY['NULL',  E'back\\slash', 'one,two', 'say "hi"', '{curly}']::text[]);

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_ukzivpkx_list_check" CHECK (pg_catalog.cardinality("flags") > 0 AND pg_catalog.array_ndims("flags") = 1 AND pg_catalog.array_lower("flags", 1) = 1);

ALTER TABLE "content"."samples" ADD CONSTRAINT "col_m67jtviq_fld_ukzivpkx_options_check" CHECK ("flags" <@ ARRAY['legal', 'review', 'urgent']::text[]);

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_jkm3irsw_list_check" CHECK (pg_catalog.cardinality("labels") > 0 AND pg_catalog.array_ndims("labels") = 1 AND pg_catalog.array_lower("labels", 1) = 1);

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_jkm3irsw_options_check" CHECK ("labels" <@ ARRAY['eco', 'new', 'sale']::text[]);

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_mxkhu94e_list_check" CHECK (pg_catalog.cardinality("marks") > 0 AND pg_catalog.array_ndims("marks") = 1 AND pg_catalog.array_lower("marks", 1) = 1);

ALTER TABLE "published"."samples" ADD CONSTRAINT "col_m67jtviq_fld_mxkhu94e_options_check" CHECK ("marks" <@ ARRAY['NULL',  E'back\\slash', 'one,two', 'say "hi"', '{curly}']::text[]);

CREATE INDEX "col_m67jtviq_fld_jkm3irsw_gin_idx" ON "content"."samples" USING gin ("labels");

CREATE INDEX "col_m67jtviq_fld_jkm3irsw_gin_idx" ON "published"."samples" USING gin ("labels");
