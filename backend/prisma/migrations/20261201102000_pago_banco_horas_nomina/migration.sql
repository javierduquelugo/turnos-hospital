-- AlterTable: Agregar horasPagadasNomina a banco_horas_saldos para pago de saldo de Banco de Horas en nómina (dejando saldo en 0h)
ALTER TABLE "banco_horas_saldos" ADD COLUMN IF NOT EXISTS "horasPagadasNomina" DOUBLE PRECISION NOT NULL DEFAULT 0;
