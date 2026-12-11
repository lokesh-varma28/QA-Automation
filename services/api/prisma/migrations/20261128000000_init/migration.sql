-- CreateTable
CREATE TABLE "test_runs" (
    "id" TEXT NOT NULL,
    "goal" TEXT NOT NULL,
    "target_url" VARCHAR(2048) NOT NULL,
    "status" VARCHAR(50) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "error" TEXT,

    CONSTRAINT "test_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "test_steps" (
    "id" TEXT NOT NULL,
    "test_run_id" TEXT NOT NULL,
    "step_number" INTEGER NOT NULL,
    "action" VARCHAR(100) NOT NULL,
    "target" TEXT,
    "value" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" VARCHAR(50) NOT NULL,
    "error" TEXT,
    "screenshot" TEXT,

    CONSTRAINT "test_steps_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "test_assertions" (
    "id" TEXT NOT NULL,
    "test_run_id" TEXT NOT NULL,
    "type" VARCHAR(100) NOT NULL,
    "expected" TEXT NOT NULL,
    "actual" TEXT,
    "passed" BOOLEAN NOT NULL,
    "message" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "test_assertions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "test_runs_status_idx" ON "test_runs"("status");

-- CreateIndex
CREATE INDEX "test_runs_created_at_idx" ON "test_runs"("created_at");

-- CreateIndex
CREATE INDEX "test_steps_test_run_id_idx" ON "test_steps"("test_run_id");

-- CreateIndex
CREATE INDEX "test_steps_step_number_idx" ON "test_steps"("step_number");

-- CreateIndex
CREATE INDEX "test_assertions_test_run_id_idx" ON "test_assertions"("test_run_id");

-- CreateIndex
CREATE INDEX "test_assertions_passed_idx" ON "test_assertions"("passed");

-- AddForeignKey
ALTER TABLE "test_steps" ADD CONSTRAINT "test_steps_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_assertions" ADD CONSTRAINT "test_assertions_test_run_id_fkey" FOREIGN KEY ("test_run_id") REFERENCES "test_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
