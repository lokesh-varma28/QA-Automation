-- AlterTable: Add persisted execution deadline for running test runs
ALTER TABLE "test_runs" ADD COLUMN "execution_deadline_at" TIMESTAMP(3);

-- CreateIndex: Composite index to support bounded recovery queries for expired running runs
CREATE INDEX "test_runs_status_execution_deadline_at_idx" ON "test_runs"("status", "execution_deadline_at");
