-- AlterTable: Add persisted queue deadline for planned test runs
ALTER TABLE "test_runs" ADD COLUMN "queue_deadline_at" TIMESTAMP(3);

-- CreateIndex: Composite index to support bounded recovery queries for expired planned runs
CREATE INDEX "test_runs_status_queue_deadline_at_idx" ON "test_runs"("status", "queue_deadline_at");
