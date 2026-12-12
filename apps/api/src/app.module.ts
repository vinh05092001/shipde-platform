import { Module, MiddlewareConsumer, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottleGuard } from './throttle/throttle.guard';
import { resolveThrottlePolicy, THROTTLE_POLICY } from './throttle/throttle.policy';
import { GlobalExceptionFilter } from './errors/global-exception.filter';
import { HealthController } from './health/health.controller';
import { HealthService } from './health/health.service';
import { PrismaModule } from './prisma/prisma.module';
import { RedisService } from './redis/redis.service';
import { StorageService } from './storage/storage.service';
import { OutboxService } from './outbox/outbox.service';
import { CorrelationMiddleware } from './correlation/correlation.middleware';
import { TenantMiddleware } from './prisma/tenant.middleware';
import { validateConfig, AppConfig } from '@shipde/config';
import { APP_CONFIG } from './config.token';

import { AuthModule } from './auth/auth.module';
import { SessionModule } from './session/session.module';
import { RbacModule } from './rbac/rbac.module';
import { InvitationsModule } from './invitations/invitations.module';
import { UsersModule } from './users/users.module';
import { ShopsModule } from './shops/shops.module';
import { BulkModule } from './bulk/bulk.module';
import { BranchesModule } from './branches/branches.module';
import { WarehousesModule } from './warehouses/warehouses.module';
import { ImportsModule } from './imports/imports.module';
import { RawImportsModule } from './raw-imports/raw-imports.module';
import { ExportsModule } from './exports/exports.module';
import { BankAllocationsModule } from './bank-allocations/bank-allocations.module';
import { BankMatchesModule } from './bank-matches/bank-matches.module';
import { BankMatchSuggestionsModule } from './bank-match-suggestions/bank-match-suggestions.module';
import { BankStatementsModule } from './bank-statements/bank-statements.module';
import { AttachmentsModule } from './attachments/attachments.module';
import { ReturnEvidenceModule } from './return-evidence/return-evidence.module';
import { ReturnIssueModule } from './return-issues/return-issue.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { SearchModule } from './search/search.module';
import { CarrierCapabilitiesModule } from './carrier-capabilities/carrier-capabilities.module';
import { RedeliveryModule } from './exception-redelivery/redelivery.module';
import { SupportModule } from './support/support.module';
import { OrdersModule } from './orders/orders.module';
import { SourceOrderImportsModule } from './source-order-imports/source-order-imports.module';
import { DraftsModule } from './drafts/drafts.module';
import { SavedViewsModule } from './lists/saved-views.module';
import { SettlementPoliciesModule } from './settlement-policies/settlement-policies.module';
import { MissingStatementListModule } from './missing-statements/missing-statement-list.module';
import { MissingStatementSweepModule } from './missing-statements/missing-statement-sweep.module';
import { CarrierCatalogModule } from './carrier-catalog/carrier-catalog.module';
import { AdminCatalogModule } from './admin-catalog/admin-catalog.module';
import { CarrierAccountsModule } from './carrier-accounts/carrier-accounts.module';
import { CarrierWebhookProcessingModule } from './carrier-webhooks/carrier-webhook-processing.module';
import { CarrierWebhooksModule } from './carrier-webhooks/carrier-webhooks.module';
import { CarrierCredentialsModule } from './carrier-credentials/carrier-credentials.module';
import { CarrierAddressMappingModule } from './carrier-address-mapping/carrier-address-mapping.module';
import { CarrierFallbackModule } from './carrier-fallback/carrier-fallback.module';
import { CarrierHealthModule } from './carrier-health/carrier-health.module';
import { NotificationsModule } from './notifications/notifications.module';
import { CodDrillDownModule } from './cod-drill-down/cod-drill-down.module';
import { BatchDrillDownModule } from './batch-drill-down/batch-drill-down.module';
import { CodLedgerModule } from './cod-ledger/cod-ledger.module';
import { ReturnCustodyModule } from './return-custody/custody.module';
import { CodDashboardModule } from './cod-dashboard/cod-dashboard.module';
import { AuditDashboardModule } from './audit-dashboard/audit-dashboard.module';
import { FindingsModule } from './audit-findings/findings.module';
import { CarrierIsolationModule } from './carrier-isolation/carrier-isolation.module';
import { RateContractsModule } from './rate-contracts/rate-contracts.module';
import { QuotesModule } from './quotes/quotes.module';
import { QuoteSnapshotsModule } from './quote-snapshots/quote-snapshots.module';
import { ClaimPoliciesModule } from './claim-policies/claim-policies.module';
import { ClaimDeadlinesModule } from './claim-deadlines/claim-deadlines.module';
import { ClaimTrackingModule } from './claim-tracking/claim-tracking.module';
import { RateVersionsModule } from './rate-versions/rate-versions.module';
import { SettlementPeriodsModule } from './settlement-periods/settlement-periods.module';
import { SettlementBatchesModule } from './settlement-batches/settlement-batches.module';
import { AdminJobsModule } from './admin-jobs/admin-jobs.module';
import { PlatformSettingsModule } from './platform-settings/platform-settings.module';
import { AdminSecurityModule } from './admin-security/admin-security.module';
import { AdminFinanceModule } from './admin-finance/admin-finance.module';
import { ShopLifecycleModule } from './shop-lifecycle/shop-lifecycle.module';
import { CarrierStatementsModule } from './carrier-statements/carrier-statements.module';
import { RetentionModule } from './privacy/retention.module';
import { ManualMatchModule } from './manual-matching/manual-match.module';
import { AddressesModule } from './addresses/addresses.module';
import { ReturnScansModule } from './return-scans/return-scans.module';
import { PickupRequestsModule } from './pickup-requests/pickup-requests.module';
import { SettlementThresholdsModule } from './settlement-thresholds/settlement-thresholds.module';
import { ServiceabilityModule } from './serviceability/serviceability.module';
import { AuditLogModule } from './audit-log/audit-log.module';
import { ShipmentCreateModule } from './shipment-create/shipment-create.module';
import { ShipmentDraftsModule } from './shipment-drafts/shipment-drafts.module';
import { CarrierSwitchModule } from './carrier-switch/carrier-switch.module';
import { ReturnsModule } from './returns/returns.module';
import { ShipmentUpdateModule } from './shipment-update/shipment-update.module';
import { SupportAccessModule } from './support-access/support-access.module';
import { ShipmentCancelModule } from './shipment-cancel/shipment-cancel.module';
import { ShippingRecoveryModule } from './shipping-recovery/shipping-recovery.module';
import { RecommendationWeightsModule } from './recommendation-weights/recommendation-weights.module';
import { TrackingStatusMappingModule } from './tracking-status-mapping/tracking-status-mapping.module';
import { WaybillLinkModule } from './shipment-waybill-link/waybill-link.module';
import { ExceptionsModule } from './exceptions/exceptions.module';
import { ExceptionTasksModule } from './exception-tasks/exception-tasks.module';
import { TrackingModule } from './tracking/tracking.module';
import { ShipmentListModule } from './shipment-list/shipment-list.module';
import { RecipientModule } from './recipient/recipient.module';
import { FindingCasesModule } from './finding-cases/finding-cases.module';
import { CarrierPerformanceModule } from './carrier-performance/carrier-performance.module';
import { ExpectedFeeModule } from './expected-fees/expected-fee.module';
import { AuditRunsModule } from './audit-runs/audit-runs.module';
import { WaybillMatchModule } from './waybill-matching/waybill-match.module';
import { StatementMatchModule } from './waybill-matching/statement-match.module';
import { ClaimEvidenceModule } from './claim-evidence/claim-evidence.module';
import { ExceptionOutcomesModule } from './exception-outcomes/exception-outcomes.module';
import { LabelsModule } from './labels/labels.module';
import { TrackingPollModule } from './tracking-poll/tracking-poll.module';
import { ReportsModule } from './reports/reports.module';
import { ClaimSubmissionsModule } from './claim-submissions/claim-submissions.module';
import { BillingModule } from './billing/billing.module';
import { DetectionModule } from './exception-detection/detection.module';
import { ObservabilityModule } from './observability/observability.module';

@Module({
  imports: [
    PrismaModule,
    ObservabilityModule,
    AuthModule,
    SessionModule,
    RbacModule,
    InvitationsModule,
    UsersModule,
    ShopsModule,
    BulkModule,
    BranchesModule,
    WarehousesModule,
    ImportsModule,
    RawImportsModule,
    ExportsModule,
    BankStatementsModule,
    BankAllocationsModule,
    BankMatchesModule,
    BankMatchSuggestionsModule,
    AttachmentsModule,
    ReturnEvidenceModule,
    ReturnIssueModule,
    OnboardingModule,
    SearchModule,
    CarrierCatalogModule,
    AdminCatalogModule,
    CarrierAccountsModule,
    CarrierWebhooksModule,
    CarrierWebhookProcessingModule,
    CarrierCredentialsModule,
    CarrierAddressMappingModule,
    CarrierFallbackModule,
    CarrierHealthModule,
    NotificationsModule,
    CodLedgerModule,
    CodDrillDownModule,
    BatchDrillDownModule,
    ReturnCustodyModule,
    CodDashboardModule,
    AuditDashboardModule,
    FindingsModule,
    SupportModule,
    CarrierIsolationModule,
    RateContractsModule,
    QuotesModule,
    QuoteSnapshotsModule,
    CarrierCapabilitiesModule,
    RedeliveryModule,
    ClaimPoliciesModule,
    ClaimDeadlinesModule,
    ClaimTrackingModule,
    RateVersionsModule,
    SettlementPeriodsModule,
    SettlementBatchesModule,
    AdminJobsModule,
    AdminSecurityModule,
    PlatformSettingsModule,
    AdminFinanceModule,
    ShopLifecycleModule,
    CarrierStatementsModule,
    RetentionModule,
    ManualMatchModule,
    OrdersModule,
    SourceOrderImportsModule,
    DraftsModule,
    SavedViewsModule,
    AddressesModule,
    SettlementThresholdsModule,
    ServiceabilityModule,
    AuditLogModule,
    ShipmentDraftsModule,
    PickupRequestsModule,
    SupportAccessModule,
    SettlementPoliciesModule,
    MissingStatementListModule,
    MissingStatementSweepModule,
    ShipmentCancelModule,
    ShipmentCreateModule,
    ShipmentUpdateModule,
    ShippingRecoveryModule,
    CarrierSwitchModule,
    RecommendationWeightsModule,
    TrackingStatusMappingModule,
    WaybillLinkModule,
    ExceptionsModule,
    ExceptionTasksModule,
    TrackingModule,
    ShipmentListModule,
    RecipientModule,
    FindingCasesModule,
    CarrierPerformanceModule,
    ExpectedFeeModule,
    AuditRunsModule,
    WaybillMatchModule,
    StatementMatchModule,
    ClaimEvidenceModule,
    ExceptionOutcomesModule,
    LabelsModule,
    TrackingPollModule,
    ReportsModule,
    ReturnScansModule,
    ReturnsModule,
    ClaimSubmissionsModule,
    BillingModule,
    DetectionModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: (): AppConfig => validateConfig(),
    },
    {
      provide: THROTTLE_POLICY,
      useFactory: (config: AppConfig) => resolveThrottlePolicy(config),
      inject: [APP_CONFIG],
    },
    // P0-2: per-user / per-tenant / per-IP budgets ahead of every controller guard.
    { provide: APP_GUARD, useClass: ThrottleGuard },
    // P1-c: canonical 400/404/500 for anything no controller filter handles.
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
    RedisService,
    StorageService,
    HealthService,
    OutboxService,
  ],
  exports: [PrismaModule, RedisService, StorageService, OutboxService],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(CorrelationMiddleware, TenantMiddleware).forRoutes('*');
  }
}
