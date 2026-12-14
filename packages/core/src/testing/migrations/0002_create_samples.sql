-- skelacms migration 0002
-- from: v1:sha256:b7de5f7a9805f02f5a73ba83e4f91eab17b43977010ec7755d0b3ab744ae6db2
-- to:   v1:sha256:6de6fe830673cebb81e9f7b9ba091b072e7f49e59927c2aa5bb427e914be8a9b

CREATE TABLE "content"."samples" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_created_at" timestamp(3) with time zone NOT NULL,
  "_created_by" uuid,
  "_published_at" timestamp(3) with time zone,
  "_published_version" integer,
  "_updated_at" timestamp(3) with time zone NOT NULL,
  "_updated_by" uuid,
  "_version" integer NOT NULL,
  "code" text COLLATE pg_catalog."C",
  "count" integer,
  "day" date,
  "kind" text COLLATE pg_catalog."C",
  "name" text,
  "rank" integer,
  CONSTRAINT "col_m67jtviq_fld_a4jqez3g_options_check" CHECK ("kind" IN ('large', 'medium', 'small')),
  CONSTRAINT "col_m67jtviq_fld_b26qdnni_range_check" CHECK ("count" >= -10 AND "count" <= 1000),
  CONSTRAINT "col_m67jtviq_fld_u5gevden_format_check" CHECK (("code" COLLATE pg_catalog."C") ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT "col_m67jtviq_fld_u5gevden_max_length_check" CHECK (pg_catalog.char_length("code") <= 200),
  CONSTRAINT "col_m67jtviq_fld_znrdikhe_max_length_check" CHECK (pg_catalog.char_length("name") <= 200),
  CONSTRAINT "col_m67jtviq_fld_znrdikhe_not_empty_check" CHECK ("name" <> ''),
  CONSTRAINT "col_m67jtviq_pk" PRIMARY KEY ("id")
);

CREATE INDEX "col_m67jtviq_created_at_idx" ON "content"."samples" ("_created_at", "id");

CREATE INDEX "col_m67jtviq_fld_a4jqez3g_asc_idx" ON "content"."samples" ("kind", "id");

CREATE INDEX "col_m67jtviq_fld_a4jqez3g_desc_idx" ON "content"."samples" ("kind" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_m67jtviq_fld_b26qdnni_asc_idx" ON "content"."samples" ("count", "id");

CREATE INDEX "col_m67jtviq_fld_b26qdnni_desc_idx" ON "content"."samples" ("count" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_m67jtviq_fld_caphf56d_asc_idx" ON "content"."samples" ("day", "id");

CREATE INDEX "col_m67jtviq_fld_caphf56d_desc_idx" ON "content"."samples" ("day" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE UNIQUE INDEX "col_m67jtviq_fld_u5gevden_key" ON "content"."samples" ("code");

CREATE INDEX "col_m67jtviq_updated_at_idx" ON "content"."samples" ("_updated_at", "id");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."samples" TO {{skelacms:admin}};

CREATE TABLE "published"."samples" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_created_at" timestamp(3) with time zone NOT NULL,
  "_created_by" uuid,
  "_published_at" timestamp(3) with time zone NOT NULL,
  "_published_by" uuid,
  "_published_version" integer NOT NULL,
  "_updated_at" timestamp(3) with time zone NOT NULL,
  "_updated_by" uuid,
  "_version" integer NOT NULL,
  "code" text COLLATE pg_catalog."C",
  "count" integer,
  "day" date,
  "kind" text COLLATE pg_catalog."C",
  "name" text,
  "rank" integer,
  CONSTRAINT "col_m67jtviq_fld_a4jqez3g_options_check" CHECK ("kind" IN ('large', 'medium', 'small')),
  CONSTRAINT "col_m67jtviq_fld_b26qdnni_range_check" CHECK ("count" >= -10 AND "count" <= 1000),
  CONSTRAINT "col_m67jtviq_fld_u5gevden_format_check" CHECK (("code" COLLATE pg_catalog."C") ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT "col_m67jtviq_fld_u5gevden_max_length_check" CHECK (pg_catalog.char_length("code") <= 200),
  CONSTRAINT "col_m67jtviq_fld_znrdikhe_max_length_check" CHECK (pg_catalog.char_length("name") <= 200),
  CONSTRAINT "col_m67jtviq_fld_znrdikhe_not_empty_check" CHECK ("name" <> ''),
  CONSTRAINT "col_m67jtviq_pk" PRIMARY KEY ("id")
);

CREATE INDEX "col_m67jtviq_created_at_idx" ON "published"."samples" ("_created_at", "id");

CREATE INDEX "col_m67jtviq_fld_a4jqez3g_asc_idx" ON "published"."samples" ("kind", "id");

CREATE INDEX "col_m67jtviq_fld_a4jqez3g_desc_idx" ON "published"."samples" ("kind" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_m67jtviq_fld_b26qdnni_asc_idx" ON "published"."samples" ("count", "id");

CREATE INDEX "col_m67jtviq_fld_b26qdnni_desc_idx" ON "published"."samples" ("count" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_m67jtviq_fld_caphf56d_asc_idx" ON "published"."samples" ("day", "id");

CREATE INDEX "col_m67jtviq_fld_caphf56d_desc_idx" ON "published"."samples" ("day" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE UNIQUE INDEX "col_m67jtviq_fld_u5gevden_key" ON "published"."samples" ("code");

CREATE INDEX "col_m67jtviq_published_at_idx" ON "published"."samples" ("_published_at", "id");

CREATE INDEX "col_m67jtviq_updated_at_idx" ON "published"."samples" ("_updated_at", "id");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "published"."samples" TO {{skelacms:admin}};

GRANT SELECT ON TABLE "published"."samples" TO {{skelacms:delivery}};
