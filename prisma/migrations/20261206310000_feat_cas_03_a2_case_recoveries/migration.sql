-- FEAT-CAS-03 A2: recovery installments of an accepted case, each proven by a bank line (BR-BNK-04). Additive only.
-- CreateTable
CREATE TABLE "finding_case_recoveries" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "merchant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "bank_line_id" UUID NOT NULL,
    "amount_vnd" BIGINT NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL,
    "recorded_by" UUID NOT NULL,
    "recorded_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "finding_case_recoveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "finding_case_recoveries_merchant_id_bank_line_id_idx" ON "finding_case_recoveries"("merchant_id", "bank_line_id");

-- CreateIndex: one installment per case and bank line (D19).
CREATE UNIQUE INDEX "finding_case_recoveries_case_id_bank_line_id_key" ON "finding_case_recoveries"("case_id", "bank_line_id");

-- AddForeignKey: the installment always belongs to its case's own shop.
ALTER TABLE "finding_case_recoveries" ADD CONSTRAINT "finding_case_recoveries_case_id_merchant_id_fkey" FOREIGN KEY ("case_id", "merchant_id") REFERENCES "finding_cases"("id", "merchant_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: the evidence line is of the same shop and cannot be deleted while it proves an installment.
ALTER TABLE "finding_case_recoveries" ADD CONSTRAINT "finding_case_recoveries_bank_line_id_merchant_id_fkey" FOREIGN KEY ("bank_line_id", "merchant_id") REFERENCES "bank_statement_import_lines"("id", "merchant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Every installment is a positive whole amount of VND (D20).
ALTER TABLE "finding_case_recoveries" ADD CONSTRAINT "finding_case_recoveries_amount_vnd_check" CHECK ("amount_vnd" > 0);
