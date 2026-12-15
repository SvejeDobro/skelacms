-- skelacms migration 0003
-- from: v1:sha256:6de6fe830673cebb81e9f7b9ba091b072e7f49e59927c2aa5bb427e914be8a9b
-- to:   v1:sha256:4592f6a177f99ee4362d76eb06e5eea860394c2cc4846d13630e6780ed5f4060

ALTER TABLE "content"."samples" ADD COLUMN "active" boolean;

ALTER TABLE "content"."samples" ADD COLUMN "done" boolean;

ALTER TABLE "published"."samples" ADD COLUMN "active" boolean;

ALTER TABLE "published"."samples" ADD COLUMN "done" boolean;
