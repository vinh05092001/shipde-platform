import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export const CAN_SERVICE_TEST = Symbol('carrier verification consumer availability');

@Injectable()
export class VerificationQueue {
  /** True only where a running consumer can test an account of this carrier in this environment. */
  constructor(
    @Inject(CAN_SERVICE_TEST)
    readonly canService: (carrierCode: string, environment: string) => boolean
  ) {}

  enqueue(tx: Prisma.TransactionClient, data: Prisma.CarrierTestRequestUncheckedCreateInput) {
    return tx.carrierTestRequest.create({ data, select: { id: true, account_id: true } });
  }
}
