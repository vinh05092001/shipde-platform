'use client';

import { PermissionGate } from '@/components/shell/PermissionGate';
import { ShellPermissions } from '@/components/shell/AppShell';
import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import { ArrowLeft, Truck, Database } from 'lucide-react';
import { CarrierAccountsPanel } from '@/features/carriers/accounts/CarrierAccountsPanel';
import { CarrierCatalogView } from '@/features/carriers/catalog';
import { useAuth } from '@/context/AuthContext';

const tabPermission = {
  accounts: 'iam:connect_observe_token',
  catalog: 'iam:carrier_catalog:read',
};

export interface CarriersSettingsPageProps {
  initialCarriers?: any[] | null;
  initialLoading?: boolean;
  initialError?: string | null;
  initialForbidden?: boolean;
  initialCorrelationId?: string | null;
}

export default function CarriersSettingsPage(props: CarriersSettingsPageProps) {
  return (
    <PermissionGate title="Hãng vận chuyển" permission={Object.values(tabPermission)}>
      <CarriersSettingsScreen {...props} />
    </PermissionGate>
  );
}

function CarriersSettingsScreen({
  initialCarriers = null,
  initialLoading = false,
  initialError = null,
  initialForbidden = false,
  initialCorrelationId = null,
}: CarriersSettingsPageProps) {
  const { token, user, merchant, isHydrating, logout } = useAuth();
  const permissions = React.useContext(ShellPermissions);
  const canReadCatalog = permissions === null || permissions.includes(tabPermission.catalog);
  const [activeTab, setActiveTab] = useState<'accounts' | 'catalog' | null>(null);

  const [carrierCode, setCarrierCode] = useState<string | null>(null);
  useEffect(() => {
    const readLocation = () => {
      const params = new URLSearchParams(window.location.search);
      const catalog = params.get('tab') === 'catalog';
      setActiveTab(catalog ? 'catalog' : 'accounts');
      setCarrierCode(catalog ? params.get('carrier') : null);
    };
    readLocation();
    window.addEventListener('popstate', readLocation);
    return () => window.removeEventListener('popstate', readLocation);
  }, []);
  const returnToCatalog = () => {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'catalog');
    url.searchParams.delete('carrier');
    window.history.replaceState(null, '', url);
    setCarrierCode(null);
    setActiveTab('catalog');
  };

  // FEAT-CAR-02 Slice B: the catalog deep link opens the carrier's catalog detail in place.
  const openCatalog = (code: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set('tab', 'catalog');
    url.searchParams.set('carrier', code);
    window.history.pushState(null, '', url);
    setCarrierCode(code);
    setActiveTab('catalog');
  };
  // The URL follows the selected tab so a reload stays there. Leaving for Accounts ends the
  // deep link, so the next catalog link opens the detail again.
  const showTab = (tab: 'accounts' | 'catalog') => {
    const url = new URL(window.location.href);
    if (tab === 'catalog') url.searchParams.set('tab', 'catalog');
    else ['tab', 'carrier'].forEach((name) => url.searchParams.delete(name));
    window.history.replaceState(null, '', url);
    if (tab === 'accounts') setCarrierCode(null);
    setActiveTab(tab);
  };
  // A connect request whose dialog closed may settle after the panel remounted (tab switch).
  const [accountsRevision, setAccountsRevision] = useState(0);
  const refreshAccounts = useCallback(() => setAccountsRevision((r) => r + 1), []);
  // FEAT-CAR-04 B: the token whose connection test got 403; every row stays locked for it.
  const [testLockedToken, setTestLockedToken] = useState<string | null>();
  // FEAT-TRK-01 B: the token whose webhook-secret reveal/rotate got 403 FORBIDDEN; every row stays locked.
  const [webhookSecretLockedToken, setWebhookSecretLockedToken] = useState<string | null>();
  // Carriers in the live catalog revision; capability links only open these (no detail 404).
  const [catalogCodes, setCatalogCodes] = useState<readonly string[] | null>(null);

  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Navigation Breadcrumb and Sub-nav */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-slate-800 transition"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Quay lại Bảng Điều Khiển</span>
            </Link>
            <span className="text-slate-300">/</span>
            <span className="text-xs font-bold text-slate-700">Hãng vận chuyển</span>
          </div>

          {/* Tab Navigation */}
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => showTab('accounts')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition ${
                activeTab === 'accounts'
                  ? 'bg-blue-50 border border-blue-200 text-blue-700'
                  : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:border-slate-300'
              }`}
              aria-pressed={activeTab === 'accounts'}
              data-testid="tab-accounts"
            >
              <Database className="w-3.5 h-3.5" />
              <span>Tài khoản hãng</span>
            </button>
            <button
              type="button"
              onClick={() => showTab('catalog')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-medium transition ${
                activeTab === 'catalog'
                  ? 'bg-orange-50 border border-orange-200 text-orange-700'
                  : 'bg-white border border-slate-200 text-slate-600 hover:text-slate-900 hover:border-slate-300'
              }`}
              aria-pressed={activeTab === 'catalog'}
              data-testid="tab-catalog"
            >
              <Truck className="w-3.5 h-3.5" />
              <span>Danh mục hãng vận chuyển</span>
            </button>
          </div>
        </div>

        <PermissionGate
          title="Hãng vận chuyển"
          permission={activeTab ? tabPermission[activeTab] : undefined}
        >
          {/* TAB 1: Accounts (FEAT-CAR-02 Slice B) */}
          {activeTab === 'accounts' && (
            <CarrierAccountsPanel
              key={`${merchant?.id ?? ''}:${user?.id ?? ''}:${token ?? ''}`}
              hydrating={isHydrating}
              token={token}
              shopId={merchant?.id ?? null}
              shopName={merchant?.name ?? ''}
              onOpenCatalog={openCatalog}
              catalogCodes={catalogCodes}
              onSignIn={logout}
              revision={accountsRevision}
              onOutcomeSettled={refreshAccounts}
              testLocked={testLockedToken === token}
              onTestForbidden={setTestLockedToken}
              webhookSecretLocked={webhookSecretLockedToken === token}
              onWebhookSecretForbidden={setWebhookSecretLockedToken}
            />
          )}

          {/* TAB 2: Carrier Catalog (FEAT-CAR-01 Slice B) */}
          {activeTab && canReadCatalog && (
            <div hidden={activeTab !== 'catalog'}>
              <CarrierCatalogView
                carrierCode={carrierCode}
                onReturnToCatalog={returnToCatalog}
                onCarriersLoaded={setCatalogCodes}
                initialCarriers={initialCarriers}
                initialLoading={initialLoading}
                initialError={initialError}
                initialForbidden={initialForbidden}
                initialCorrelationId={initialCorrelationId}
              />
            </div>
          )}
        </PermissionGate>
      </div>
    </div>
  );
}
