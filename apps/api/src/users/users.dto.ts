import type { UpdateUserRequest } from '@shipde/contracts';

export const MERCHANT_USER_ROLES = ['OWNER', 'OPS_CSKH', 'WAREHOUSE', 'ACCOUNTANT'] as const;

export type UpdateUserDto = UpdateUserRequest;

export interface SuspendUserDto {
  reason: string;
}

export interface ActivateUserDto {
  reason?: string;
}

export interface DeactivateUserDto {
  reason?: string;
}
