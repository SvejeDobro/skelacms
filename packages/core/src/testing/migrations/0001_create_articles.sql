-- skelacms migration 0001
-- from: v1:sha256:46632c95630c0ba9d814949458fe12fd1da038e5ee6564fe45741b070d24c1c2
-- to:   v1:sha256:b7de5f7a9805f02f5a73ba83e4f91eab17b43977010ec7755d0b3ab744ae6db2

CREATE TABLE "content"."articles" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_created_at" timestamp(3) with time zone NOT NULL,
  "_created_by" uuid,
  "_published_at" timestamp(3) with time zone,
  "_published_version" integer,
  "_updated_at" timestamp(3) with time zone NOT NULL,
  "_updated_by" uuid,
  "_version" integer NOT NULL,
  "internal_notes" text,
  "published_on" date,
  "status" text COLLATE pg_catalog."C",
  CONSTRAINT "col_7d5ycgx6_fld_5jgkfims_options_check" CHECK ("status" IN ('idea', 'ready', 'writing')),
  CONSTRAINT "col_7d5ycgx6_fld_dfbki4zr_max_length_check" CHECK (pg_catalog.char_length("internal_notes") <= 200),
  CONSTRAINT "col_7d5ycgx6_fld_dfbki4zr_not_empty_check" CHECK ("internal_notes" <> ''),
  CONSTRAINT "col_7d5ycgx6_pk" PRIMARY KEY ("id")
);

CREATE INDEX "col_7d5ycgx6_created_at_idx" ON "content"."articles" ("_created_at", "id");

CREATE INDEX "col_7d5ycgx6_fld_5jgkfims_asc_idx" ON "content"."articles" ("status", "id");

CREATE INDEX "col_7d5ycgx6_fld_5jgkfims_desc_idx" ON "content"."articles" ("status" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_7d5ycgx6_fld_y93kweyg_asc_idx" ON "content"."articles" ("published_on", "id");

CREATE INDEX "col_7d5ycgx6_fld_y93kweyg_desc_idx" ON "content"."articles" ("published_on" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_7d5ycgx6_updated_at_idx" ON "content"."articles" ("_updated_at", "id");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."articles" TO {{skelacms:admin}};

CREATE TABLE "published"."articles" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_created_at" timestamp(3) with time zone NOT NULL,
  "_created_by" uuid,
  "_published_at" timestamp(3) with time zone NOT NULL,
  "_published_by" uuid,
  "_published_version" integer NOT NULL,
  "_updated_at" timestamp(3) with time zone NOT NULL,
  "_updated_by" uuid,
  "_version" integer NOT NULL,
  "published_on" date,
  "status" text COLLATE pg_catalog."C",
  CONSTRAINT "col_7d5ycgx6_fld_5jgkfims_options_check" CHECK ("status" IN ('idea', 'ready', 'writing')),
  CONSTRAINT "col_7d5ycgx6_pk" PRIMARY KEY ("id")
);

CREATE INDEX "col_7d5ycgx6_created_at_idx" ON "published"."articles" ("_created_at", "id");

CREATE INDEX "col_7d5ycgx6_fld_5jgkfims_asc_idx" ON "published"."articles" ("status", "id");

CREATE INDEX "col_7d5ycgx6_fld_5jgkfims_desc_idx" ON "published"."articles" ("status" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_7d5ycgx6_fld_y93kweyg_asc_idx" ON "published"."articles" ("published_on", "id");

CREATE INDEX "col_7d5ycgx6_fld_y93kweyg_desc_idx" ON "published"."articles" ("published_on" DESC NULLS LAST, "id" DESC NULLS LAST);

CREATE INDEX "col_7d5ycgx6_published_at_idx" ON "published"."articles" ("_published_at", "id");

CREATE INDEX "col_7d5ycgx6_updated_at_idx" ON "published"."articles" ("_updated_at", "id");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "published"."articles" TO {{skelacms:admin}};

GRANT SELECT ON TABLE "published"."articles" TO {{skelacms:delivery}};

CREATE TABLE "content"."articles__locales" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_document_id" uuid NOT NULL,
  "_locale" text NOT NULL,
  "body" text,
  "slug" text COLLATE pg_catalog."C",
  "title" text,
  CONSTRAINT "col_7d5ycgx6_fld_njp57ye3_not_empty_check" CHECK ("body" <> ''),
  CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_max_length_check" CHECK (pg_catalog.char_length("title") <= 200),
  CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_not_empty_check" CHECK ("title" <> ''),
  CONSTRAINT "col_7d5ycgx6_fld_tifuuzpi_format_check" CHECK (("slug" COLLATE pg_catalog."C") ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT "col_7d5ycgx6_fld_tifuuzpi_max_length_check" CHECK (pg_catalog.char_length("slug") <= 200),
  CONSTRAINT "col_7d5ycgx6_locales_document_fk" FOREIGN KEY ("_document_id") REFERENCES "content"."articles" ("id") ON DELETE CASCADE,
  CONSTRAINT "col_7d5ycgx6_locales_document_locale_key" UNIQUE ("_document_id", "_locale"),
  CONSTRAINT "col_7d5ycgx6_locales_pk" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "col_7d5ycgx6_fld_tifuuzpi_key" ON "content"."articles__locales" ("_locale", "slug");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "content"."articles__locales" TO {{skelacms:admin}};

CREATE TABLE "published"."articles__locales" (
  "id" uuid DEFAULT pg_catalog.uuidv7() NOT NULL,
  "_document_id" uuid NOT NULL,
  "_locale" text NOT NULL,
  "body" text,
  "slug" text COLLATE pg_catalog."C",
  "title" text,
  CONSTRAINT "col_7d5ycgx6_fld_njp57ye3_not_empty_check" CHECK ("body" <> ''),
  CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_max_length_check" CHECK (pg_catalog.char_length("title") <= 200),
  CONSTRAINT "col_7d5ycgx6_fld_r5fm3mt5_not_empty_check" CHECK ("title" <> ''),
  CONSTRAINT "col_7d5ycgx6_fld_tifuuzpi_format_check" CHECK (("slug" COLLATE pg_catalog."C") ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT "col_7d5ycgx6_fld_tifuuzpi_max_length_check" CHECK (pg_catalog.char_length("slug") <= 200),
  CONSTRAINT "col_7d5ycgx6_locales_document_fk" FOREIGN KEY ("_document_id") REFERENCES "published"."articles" ("id") ON DELETE CASCADE,
  CONSTRAINT "col_7d5ycgx6_locales_document_locale_key" UNIQUE ("_document_id", "_locale"),
  CONSTRAINT "col_7d5ycgx6_locales_pk" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "col_7d5ycgx6_fld_tifuuzpi_key" ON "published"."articles__locales" ("_locale", "slug");

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "published"."articles__locales" TO {{skelacms:admin}};

GRANT SELECT ON TABLE "published"."articles__locales" TO {{skelacms:delivery}};
