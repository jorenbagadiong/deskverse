-- DV-007A Phase A: Tempo scheduling foundation. Scheduled never means Published.
-- Lets a schedule reference the exact approval decision together with its pins.
ALTER TABLE "approval_decisions"
ADD CONSTRAINT "approval_decisions_schedule_pin_unique" UNIQUE (
  "id",
  "deliverable_id",
  "review_id",
  "review_version",
  "review_checksum",
  "deliverable_sha256"
);

--> statement-breakpoint
CREATE TABLE "tempo_schedule_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "schedule_id" uuid NOT NULL,
  "revision" integer NOT NULL,
  "kind" text NOT NULL,
  "reason" text,
  "details" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "request_id" uuid,
  "request_hash" text,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CONSTRAINT "tempo_schedule_events_request_id_unique" UNIQUE ("request_id"),
  CONSTRAINT "tempo_schedule_events_revision_unique" UNIQUE ("schedule_id", "revision"),
  CONSTRAINT "tempo_schedule_events_kind_check" CHECK (
    "tempo_schedule_events"."kind" IN (
      'created',
      'rescheduled',
      'cancelled',
      'superseded',
      'invalidated',
      'reconfirmed'
    )
  ),
  CONSTRAINT "tempo_schedule_events_request_check" CHECK (
    ("tempo_schedule_events"."request_id" IS NULL) = ("tempo_schedule_events"."request_hash" IS NULL)
    AND (
      "tempo_schedule_events"."request_hash" IS NULL
      OR "tempo_schedule_events"."request_hash" ~ '^[0-9a-f]{64}$'
    )
    AND (
      (
        "tempo_schedule_events"."kind" IN (
          'created',
          'rescheduled',
          'cancelled',
          'reconfirmed'
        )
      ) = ("tempo_schedule_events"."request_id" IS NOT NULL)
    )
  ),
  CONSTRAINT "tempo_schedule_events_reason_check" CHECK (
    ("tempo_schedule_events"."kind" = 'invalidated') = ("tempo_schedule_events"."reason" IS NOT NULL)
  ),
  CONSTRAINT "tempo_schedule_events_details_check" CHECK (
    jsonb_typeof("tempo_schedule_events"."details") = 'object'
    AND pg_column_size("tempo_schedule_events"."details") <= 8192
  )
);

--> statement-breakpoint
CREATE TABLE "tempo_schedules" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "ticket_id" uuid NOT NULL,
  "product_id" uuid NOT NULL,
  "deliverable_id" uuid NOT NULL,
  "deliverable_version" integer NOT NULL,
  "deliverable_sha256" text NOT NULL,
  "review_id" uuid NOT NULL,
  "review_version" integer NOT NULL,
  "review_checksum" text NOT NULL,
  "decision_id" uuid NOT NULL,
  "platform" text NOT NULL,
  "scheduled_at" timestamp with time zone NOT NULL,
  "time_zone" text NOT NULL,
  "local_date" date NOT NULL,
  "local_time" time(0) NOT NULL,
  "utc_offset_minutes" integer NOT NULL,
  "owner_time_zone" text NOT NULL,
  "quota_date" date NOT NULL,
  "priority" text DEFAULT 'normal' NOT NULL,
  "status" text DEFAULT 'scheduled' NOT NULL,
  "revision" integer DEFAULT 1 NOT NULL,
  "invalidated_at" timestamp with time zone,
  "invalidation_reason" text,
  "cancelled_at" timestamp with time zone,
  "cancel_reason" text,
  "superseded_at" timestamp with time zone,
  "superseded_by" uuid,
  "created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CONSTRAINT "tempo_schedules_platform_check" CHECK (
    "tempo_schedules"."platform" IN (
      'tiktok',
      'instagram_reels',
      'youtube_shorts',
      'other'
    )
  ),
  CONSTRAINT "tempo_schedules_priority_check" CHECK (
    "tempo_schedules"."priority" IN ('low', 'normal', 'high')
  ),
  CONSTRAINT "tempo_schedules_status_check" CHECK (
    "tempo_schedules"."status" IN ('scheduled', 'cancelled', 'superseded')
  ),
  CONSTRAINT "tempo_schedules_revision_check" CHECK ("tempo_schedules"."revision" >= 1),
  CONSTRAINT "tempo_schedules_hash_check" CHECK (
    "tempo_schedules"."deliverable_sha256" ~ '^[0-9a-f]{64}$'
  ),
  CONSTRAINT "tempo_schedules_minute_check" CHECK (
    date_trunc('minute', "tempo_schedules"."scheduled_at") = "tempo_schedules"."scheduled_at"
  ),
  CONSTRAINT "tempo_schedules_zone_check" CHECK (
    char_length("tempo_schedules"."time_zone") BETWEEN 1 AND 64
    AND char_length("tempo_schedules"."owner_time_zone") BETWEEN 1 AND 64
  ),
  CONSTRAINT "tempo_schedules_offset_check" CHECK (
    "tempo_schedules"."utc_offset_minutes" BETWEEN -840 AND 840
    AND (
      "tempo_schedules"."scheduled_at" AT TIME ZONE 'UTC'
    ) + make_interval(mins => "tempo_schedules"."utc_offset_minutes") = "tempo_schedules"."local_date" + "tempo_schedules"."local_time"
  ),
  CONSTRAINT "tempo_schedules_local_check" CHECK (
    (
      "tempo_schedules"."scheduled_at" AT TIME ZONE "tempo_schedules"."time_zone"
    ) = "tempo_schedules"."local_date" + "tempo_schedules"."local_time"
  ),
  CONSTRAINT "tempo_schedules_quota_date_check" CHECK (
    (
      "tempo_schedules"."scheduled_at" AT TIME ZONE "tempo_schedules"."owner_time_zone"
    )::date = "tempo_schedules"."quota_date"
  ),
  CONSTRAINT "tempo_schedules_invalidation_check" CHECK (
    ("tempo_schedules"."invalidated_at" IS NULL) = ("tempo_schedules"."invalidation_reason" IS NULL)
    AND (
      "tempo_schedules"."invalidation_reason" IS NULL
      OR "tempo_schedules"."invalidation_reason" IN (
        'approval_changed',
        'new_pixel_version',
        'new_vera_review',
        'ticket_archived',
        'ticket_inputs_changed',
        'product_inputs_changed',
        'product_removed',
        'product_references_changed',
        'product_media_changed',
        'eligibility_failed',
        'preferences_changed'
      )
    )
  ),
  CONSTRAINT "tempo_schedules_cancel_check" CHECK (
    ("tempo_schedules"."status" = 'cancelled') = ("tempo_schedules"."cancelled_at" IS NOT NULL)
    AND ("tempo_schedules"."cancelled_at" IS NULL) = ("tempo_schedules"."cancel_reason" IS NULL)
    AND (
      "tempo_schedules"."cancel_reason" IS NULL
      OR (
        length(btrim("tempo_schedules"."cancel_reason")) > 0
        AND char_length("tempo_schedules"."cancel_reason") <= 500
      )
    )
  ),
  CONSTRAINT "tempo_schedules_supersede_check" CHECK (
    ("tempo_schedules"."status" = 'superseded') = ("tempo_schedules"."superseded_at" IS NOT NULL)
    AND ("tempo_schedules"."superseded_at" IS NULL) = ("tempo_schedules"."superseded_by" IS NULL)
    AND "tempo_schedules"."superseded_by" IS DISTINCT FROM "tempo_schedules"."id"
  )
);

--> statement-breakpoint
CREATE TABLE "tempo_settings" (
  "id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
  "owner_time_zone" text NOT NULL,
  "daily_limit" integer DEFAULT 1 NOT NULL,
  "platform_limits" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "windows" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "version" integer DEFAULT 1 NOT NULL,
  "updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
  CONSTRAINT "tempo_settings_singleton_check" CHECK ("tempo_settings"."id" = 1),
  CONSTRAINT "tempo_settings_zone_check" CHECK (
    char_length("tempo_settings"."owner_time_zone") BETWEEN 1 AND 64
    AND (
      now() AT TIME ZONE "tempo_settings"."owner_time_zone"
    ) IS NOT NULL
  ),
  CONSTRAINT "tempo_settings_limit_check" CHECK ("tempo_settings"."daily_limit" BETWEEN 1 AND 10),
  CONSTRAINT "tempo_settings_platform_limits_check" CHECK (
    jsonb_typeof("tempo_settings"."platform_limits") = 'object'
    AND pg_column_size("tempo_settings"."platform_limits") <= 1024
  ),
  CONSTRAINT "tempo_settings_windows_check" CHECK (
    jsonb_typeof("tempo_settings"."windows") = 'array'
    AND jsonb_array_length("tempo_settings"."windows") <= 14
    AND pg_column_size("tempo_settings"."windows") <= 4096
  ),
  CONSTRAINT "tempo_settings_version_check" CHECK ("tempo_settings"."version" >= 1)
);

--> statement-breakpoint
ALTER TABLE "tempo_schedule_events"
ADD CONSTRAINT "tempo_schedule_events_schedule_id_tempo_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."tempo_schedules" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
ALTER TABLE "tempo_schedules"
ADD CONSTRAINT "tempo_schedules_deliverable_id_pixel_deliverables_id_fk" FOREIGN KEY ("deliverable_id") REFERENCES "public"."pixel_deliverables" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
ALTER TABLE "tempo_schedules"
ADD CONSTRAINT "tempo_schedules_review_pin_fk" FOREIGN KEY (
  "review_id",
  "ticket_id",
  "product_id",
  "deliverable_id",
  "deliverable_version",
  "deliverable_sha256",
  "review_version",
  "review_checksum"
) REFERENCES "public"."vera_reviews" (
  "id",
  "ticket_id",
  "product_id",
  "deliverable_id",
  "deliverable_version",
  "deliverable_sha256",
  "review_version",
  "checksum"
) ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
ALTER TABLE "tempo_schedules"
ADD CONSTRAINT "tempo_schedules_decision_pin_fk" FOREIGN KEY (
  "decision_id",
  "deliverable_id",
  "review_id",
  "review_version",
  "review_checksum",
  "deliverable_sha256"
) REFERENCES "public"."approval_decisions" (
  "id",
  "deliverable_id",
  "review_id",
  "review_version",
  "review_checksum",
  "deliverable_sha256"
) ON DELETE RESTRICT ON UPDATE NO ACTION;

--> statement-breakpoint
CREATE UNIQUE INDEX "tempo_schedules_active_deliverable_unique" ON "tempo_schedules" USING btree ("deliverable_id")
WHERE
  "tempo_schedules"."status" = 'scheduled';

--> statement-breakpoint
CREATE UNIQUE INDEX "tempo_schedules_active_product_unique" ON "tempo_schedules" USING btree ("product_id")
WHERE
  "tempo_schedules"."status" = 'scheduled';

--> statement-breakpoint
CREATE INDEX "tempo_schedules_quota_idx" ON "tempo_schedules" USING btree ("quota_date", "platform")
WHERE
  "tempo_schedules"."status" = 'scheduled';

--> statement-breakpoint
CREATE INDEX "tempo_schedules_due_idx" ON "tempo_schedules" USING btree ("scheduled_at")
WHERE
  "tempo_schedules"."status" = 'scheduled';

--> statement-breakpoint
CREATE INDEX "tempo_schedules_ticket_idx" ON "tempo_schedules" USING btree ("ticket_id", "created_at");

--> statement-breakpoint
-- Hand-added (DV-007A): guarantees enforced by PostgreSQL itself.
-- 1. A superseded schedule points at the schedule that replaced it. The
--    replacement is inserted after the old row leaves the "scheduled" state,
--    so the reference is checked at commit.
ALTER TABLE "tempo_schedules"
ADD CONSTRAINT "tempo_schedules_superseded_by_fk" FOREIGN KEY ("superseded_by") REFERENCES "public"."tempo_schedules" ("id") ON DELETE RESTRICT ON UPDATE NO ACTION
DEFERRABLE INITIALLY DEFERRED;

--> statement-breakpoint
-- 2. History is append-only.
CREATE TRIGGER tempo_schedule_events_immutable
BEFORE UPDATE OR DELETE ON tempo_schedule_events FOR EACH ROW
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
CREATE TRIGGER tempo_schedule_events_no_truncate
BEFORE TRUNCATE ON tempo_schedule_events FOR EACH STATEMENT
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
CREATE TRIGGER tempo_schedules_no_delete
BEFORE DELETE ON tempo_schedules FOR EACH ROW
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
CREATE TRIGGER tempo_schedules_no_truncate
BEFORE TRUNCATE ON tempo_schedules FOR EACH STATEMENT
EXECUTE FUNCTION deskverse_refuse_change ();

--> statement-breakpoint
-- 3. Schedule rows: exact approved pins, terminal states, revision steps and
--    persistent invalidation. Only an explicit reconfirmation clears an
--    invalidation, and only together with a fresh (or re-verified) pin.
CREATE FUNCTION deskverse_tempo_schedule_guard () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'scheduled' OR NEW.revision <> 1 OR NEW.invalidated_at IS NOT NULL THEN
      RAISE EXCEPTION 'A new schedule must start active at revision 1' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSE
    IF OLD.status <> 'scheduled' THEN
      RAISE EXCEPTION 'Cancelled and superseded schedules are immutable' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF (NEW.id, NEW.ticket_id, NEW.product_id, NEW.deliverable_id, NEW.deliverable_version, NEW.deliverable_sha256, NEW.platform, NEW.created_at)
      IS DISTINCT FROM (OLD.id, OLD.ticket_id, OLD.product_id, OLD.deliverable_id, OLD.deliverable_version, OLD.deliverable_sha256, OLD.platform, OLD.created_at) THEN
      RAISE EXCEPTION 'A schedule''s video and platform are immutable' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.revision <> OLD.revision + 1 THEN
      RAISE EXCEPTION 'Every schedule change must advance its revision by one' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.invalidated_at IS NOT NULL AND NEW.invalidated_at IS NOT NULL
      AND (NEW.invalidated_at, NEW.invalidation_reason) IS DISTINCT FROM (OLD.invalidated_at, OLD.invalidation_reason) THEN
      RAISE EXCEPTION 'An invalidation is permanent until reconfirmed' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT (OLD.invalidated_at IS NOT NULL AND NEW.invalidated_at IS NULL)
      AND (NEW.decision_id, NEW.review_id, NEW.review_version, NEW.review_checksum)
        IS DISTINCT FROM (OLD.decision_id, OLD.review_id, OLD.review_version, OLD.review_checksum) THEN
      RAISE EXCEPTION 'Approval pins change only on an explicit reconfirmation' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.invalidated_at IS NOT NULL AND NEW.status = 'scheduled'
      AND (NEW.scheduled_at, NEW.time_zone, NEW.local_date, NEW.local_time, NEW.utc_offset_minutes, NEW.owner_time_zone, NEW.quota_date, NEW.priority)
        IS DISTINCT FROM (OLD.scheduled_at, OLD.time_zone, OLD.local_date, OLD.local_time, OLD.utc_offset_minutes, OLD.owner_time_zone, OLD.quota_date, OLD.priority) THEN
      RAISE EXCEPTION 'An invalidated schedule must be reconfirmed before it is rescheduled' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF NEW.status = 'scheduled' AND NEW.invalidated_at IS NULL
    AND (TG_OP = 'INSERT' OR NEW.decision_id IS DISTINCT FROM OLD.decision_id OR OLD.invalidated_at IS NOT NULL)
    AND NOT EXISTS (
      SELECT 1 FROM approval_decisions a
      WHERE a.id = NEW.decision_id AND a.deliverable_id = NEW.deliverable_id AND a.kind = 'approved'
        AND NOT EXISTS (SELECT 1 FROM approval_decisions n WHERE n.deliverable_id = a.deliverable_id AND n.previous_id = a.id)
    ) THEN
    RAISE EXCEPTION 'A schedule must pin the current approval of its video' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

--> statement-breakpoint
CREATE TRIGGER tempo_schedules_guard
BEFORE INSERT OR UPDATE ON tempo_schedules FOR EACH ROW
EXECUTE FUNCTION deskverse_tempo_schedule_guard ();

--> statement-breakpoint
-- 4. Every schedule revision has exactly one history event, checked at commit.
CREATE FUNCTION deskverse_tempo_history_guard () RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM tempo_schedule_events e WHERE e.schedule_id = NEW.id AND e.revision = NEW.revision) THEN
    RAISE EXCEPTION 'Schedule revision % has no history event', NEW.revision USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$;

--> statement-breakpoint
CREATE CONSTRAINT TRIGGER tempo_schedules_history
AFTER INSERT OR UPDATE ON tempo_schedules
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
EXECUTE FUNCTION deskverse_tempo_history_guard ();

--> statement-breakpoint
-- 5. Persistent invalidation. Runs inside the transaction that changes an
--    input, so it commits or rolls back with that change. Each active,
--    still-valid schedule in scope is marked once, its revision advances and
--    an "invalidated" event is appended. Reverting the change later never
--    clears the mark.
--
--    Concurrency: every application writer of these rows already holds the
--    lock Tempo takes before scheduling (the ticket row for ticket, product,
--    reference, asset and approval changes; the per-product Pixel and
--    per-video Vera advisory locks for new versions), so a schedule commit
--    and an input change are serialized and this statement sees committed
--    schedules (READ COMMITTED). Filesystem changes to MP4s are not visible
--    to PostgreSQL; live eligibility rehashes the file at due time.
CREATE FUNCTION deskverse_tempo_mark (p_ids UUID[], p_reason text, p_details jsonb) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  WITH hit AS (
    UPDATE tempo_schedules s
       SET invalidated_at = clock_timestamp(), invalidation_reason = p_reason, revision = s.revision + 1
     WHERE s.id = ANY (p_ids) AND s.status = 'scheduled' AND s.invalidated_at IS NULL
    RETURNING s.id, s.revision
  )
  INSERT INTO tempo_schedule_events (schedule_id, revision, kind, reason, details)
  SELECT hit.id, hit.revision, 'invalidated', p_reason, p_details FROM hit;
END;
$$;

--> statement-breakpoint
CREATE FUNCTION deskverse_tempo_invalidate () RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ids uuid[];
  reason text;
  source jsonb := jsonb_build_object('source', TG_TABLE_NAME, 'operation', TG_OP);
BEGIN
  IF TG_TABLE_NAME = 'approval_decisions' THEN
    reason := 'approval_changed';
    ids := ARRAY(SELECT id FROM tempo_schedules WHERE deliverable_id = NEW.deliverable_id AND decision_id <> NEW.id AND status = 'scheduled' AND invalidated_at IS NULL);
    source := source || jsonb_build_object('decisionId', NEW.id, 'decision', NEW.kind);
  ELSIF TG_TABLE_NAME = 'pixel_deliverables' THEN
    reason := 'new_pixel_version';
    ids := ARRAY(SELECT id FROM tempo_schedules WHERE product_id = NEW.product_id AND deliverable_id <> NEW.id AND status = 'scheduled' AND invalidated_at IS NULL);
    source := source || jsonb_build_object('deliverableId', NEW.id, 'version', NEW.deliverable_version);
  ELSIF TG_TABLE_NAME = 'vera_reviews' THEN
    reason := 'new_vera_review';
    ids := ARRAY(SELECT id FROM tempo_schedules WHERE deliverable_id = NEW.deliverable_id AND review_id <> NEW.id AND status = 'scheduled' AND invalidated_at IS NULL);
    source := source || jsonb_build_object('reviewId', NEW.id, 'version', NEW.review_version);
  ELSIF TG_TABLE_NAME = 'affiliate_tickets' THEN
    IF NEW.status = 'archived' AND OLD.status <> 'archived' THEN
      reason := 'ticket_archived';
    ELSIF (NEW.number, NEW.title, NEW.platform, NEW.priority, NEW.instructions, NEW.publishing_preferences)
      IS DISTINCT FROM (OLD.number, OLD.title, OLD.platform, OLD.priority, OLD.instructions, OLD.publishing_preferences) THEN
      reason := 'ticket_inputs_changed';
    ELSE
      RETURN NULL;
    END IF;
    ids := ARRAY(SELECT id FROM tempo_schedules WHERE ticket_id = NEW.id AND status = 'scheduled' AND invalidated_at IS NULL);
  ELSIF TG_TABLE_NAME = 'ticket_products' THEN
    IF TG_OP = 'DELETE' THEN
      reason := 'product_removed';
    ELSIF (NEW.position, NEW.name, NEW.affiliate_url, NEW.description, NEW.specifications, NEW.notes, NEW.source, NEW.media_rights, NEW.media_rights_note)
      IS DISTINCT FROM (OLD.position, OLD.name, OLD.affiliate_url, OLD.description, OLD.specifications, OLD.notes, OLD.source, OLD.media_rights, OLD.media_rights_note) THEN
      reason := 'product_inputs_changed';
    ELSE
      RETURN NULL;
    END IF;
    ids := ARRAY(SELECT id FROM tempo_schedules WHERE product_id = OLD.id AND status = 'scheduled' AND invalidated_at IS NULL);
  ELSIF TG_TABLE_NAME IN ('ticket_references', 'ticket_assets') THEN
    reason := CASE TG_TABLE_NAME WHEN 'ticket_references' THEN 'product_references_changed' ELSE 'product_media_changed' END;
    ids := ARRAY(
      SELECT id FROM tempo_schedules
       WHERE product_id IN (
         SELECT (CASE WHEN TG_OP = 'DELETE' THEN OLD.product_id ELSE NEW.product_id END)
         UNION SELECT (CASE WHEN TG_OP = 'UPDATE' THEN OLD.product_id END)
       )
         AND status = 'scheduled' AND invalidated_at IS NULL);
  ELSE
    RETURN NULL;
  END IF;
  IF cardinality(ids) > 0 THEN
    PERFORM deskverse_tempo_mark(ids, reason, source);
  END IF;
  RETURN NULL;
END;
$$;

--> statement-breakpoint
CREATE TRIGGER tempo_invalidate_on_decision
AFTER INSERT ON approval_decisions FOR EACH ROW
EXECUTE FUNCTION deskverse_tempo_invalidate ();

--> statement-breakpoint
CREATE TRIGGER tempo_invalidate_on_pixel
AFTER INSERT ON pixel_deliverables FOR EACH ROW
EXECUTE FUNCTION deskverse_tempo_invalidate ();

--> statement-breakpoint
CREATE TRIGGER tempo_invalidate_on_vera
AFTER INSERT ON vera_reviews FOR EACH ROW
EXECUTE FUNCTION deskverse_tempo_invalidate ();

--> statement-breakpoint
CREATE TRIGGER tempo_invalidate_on_ticket
AFTER UPDATE ON affiliate_tickets FOR EACH ROW
EXECUTE FUNCTION deskverse_tempo_invalidate ();

--> statement-breakpoint
CREATE TRIGGER tempo_invalidate_on_product
AFTER UPDATE OR DELETE ON ticket_products FOR EACH ROW
EXECUTE FUNCTION deskverse_tempo_invalidate ();

--> statement-breakpoint
CREATE TRIGGER tempo_invalidate_on_reference
AFTER INSERT OR UPDATE OR DELETE ON ticket_references FOR EACH ROW
EXECUTE FUNCTION deskverse_tempo_invalidate ();

--> statement-breakpoint
CREATE TRIGGER tempo_invalidate_on_asset
AFTER INSERT OR UPDATE OR DELETE ON ticket_assets FOR EACH ROW
EXECUTE FUNCTION deskverse_tempo_invalidate ();
