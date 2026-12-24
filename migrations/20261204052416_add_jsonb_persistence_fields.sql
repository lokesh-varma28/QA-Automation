-- AlterTable: Add JSONB columns and missing timestamps for complete test-run persistence
-- This migration adds:
-- 1. updatedAt - Timestamp of last modification (auto-updated by Prisma)
-- 2. plannedAt - Timestamp when planning phase completed
-- 3. plannerOutput - JSONB column for complete planner response
-- 4. executionResult - JSONB column for complete execution data (findings, interactiveTesting, etc.)
-- 5. statusHistory - JSONB array for status transition audit trail

ALTER TABLE "test_runs" ADD COLUMN "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "test_runs" ADD COLUMN "planned_at" TIMESTAMP(3);
ALTER TABLE "test_runs" ADD COLUMN "planner_output" JSONB;
ALTER TABLE "test_runs" ADD COLUMN "execution_result" JSONB;
ALTER TABLE "test_runs" ADD COLUMN "status_history" JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Optional: Add GIN indexes for JSONB queries (improves query performance on JSON fields)
CREATE INDEX "test_runs_planner_output_idx" ON "test_runs" USING GIN ("planner_output");
CREATE INDEX "test_runs_execution_result_idx" ON "test_runs" USING GIN ("execution_result");
