'use client';

import React from 'react';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { UserManagementTab, UserManagementTabProps } from '@/components/UserManagementTab';
import { UserExportLauncher } from '@/features/exports';

export default function UsersSettingsPage(props?: UserManagementTabProps) {
  return (
    <div className="min-h-screen bg-slate-50 py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* Navigation Breadcrumb & FEAT-COM-05 B2a User Export Entry Point */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 hover:text-slate-800 transition"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Quay lại Bảng Điều Khiển</span>
            </Link>
            <span className="text-slate-400" aria-hidden="true">
              /
            </span>
            <span className="text-xs font-bold text-slate-700">
              Cài đặt Cửa hàng &amp; Phân quyền
            </span>
          </div>
          {!props?.initialForbidden && <UserExportLauncher />}
        </div>

        {/* Page Content */}
        <UserManagementTab {...props} />
      </div>
    </div>
  );
}
