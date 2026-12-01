import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

export const CAN_SERVICE_TEST = Symbol('carrier verification consumer availability');

@Injectable()
export class VerificationQueue {
  constructor(@Inject(CAN_SERVICE_TEST) readonly canService: (environment: string) => boolean) {}

  enqueue(tx: Prisma.TransactionClient, data: Prisma.CarrierTestRequestUncheckedCreateInput) {
    return tx.carrierTestRequest.create({ data, select: { id: true, account_id: true } });
  }
}
