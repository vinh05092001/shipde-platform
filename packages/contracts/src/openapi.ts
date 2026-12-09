export interface paths {
  '/exports': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the merchant's retained exports for the resources the caller can export
     * @description Newest first by created_at, then id. Only users jobs (iam:manage_users), warehouses jobs (iam:shop_config) and audit_logs jobs (the audit reader rule) the caller can export now are listed; a caller with neither, or a resource filter the caller may not export, gets 403 FORBIDDEN. Expired jobs are omitted. Items carry no row results, metadata or error message; filters are masked without pii:unmask. download_url is omitted when download would refuse the caller's PII permission.
     */
    get: operations['listExports'];
    put?: never;
    /**
     * Generate a CSV of users, scoped warehouses or the audit trail of the authenticated merchant
     * @description users requires iam:manage_users. warehouses requires iam:shop_config and exports only the warehouses the caller's live warehouse_scopes match by id or code ('*' matches all, an empty list matches none). Each other warehouse of the merchant is a skipped SCOPE_FORBIDDEN row result without an entity_id. audit_logs requires the audit reader rule of listAuditLogs (an active session, live audit:view, no platform operator, and the '*' store scope for anyone but the owner) on create, inspect, list and download; the file holds the same masked projection as listAuditLogs, newest first, and no PII.
     */
    post: operations['createUserCsvExport'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/exports/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /** Inspect a tenant export and its row results */
    get: operations['getUserCsvExport'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/exports/{id}/download': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /**
     * Download the completed CSV with current export and PII permissions
     * @description A warehouse file returns 403 SCOPE_FORBIDDEN unless the caller's live scopes cover every exported warehouse.
     */
    get: operations['downloadUserCsvExport'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/support/requests': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List support requests for the authenticated shop */
    get: operations['listSupportRequests'];
    put?: never;
    /**
     * Submit a support ticket for the authenticated shop
     * @description Requires support:request_create. Reusing the same shop key and body within 24 hours returns the original ticket ID. With draft_version, draft_writer or draft_create_id, the creating transaction also discards the caller's support_request draft (FEAT-COM-08 D8); a replay does not.
     */
    post: operations['createSupportRequest'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/support/requests/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Read a ticket belonging to the authenticated shop */
    get: operations['getSupportRequest'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/support/requests/{id}/replies': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /**
     * Read the reply thread of a ticket belonging to the authenticated shop
     * @description Requires support:request_read. Oldest first. Unknown query parameters return 400.
     */
    get: operations['listSupportReplies'];
    put?: never;
    /**
     * Post a shop reply on a ticket belonging to the authenticated shop
     * @description Requires support:request_reply. A reply on WAITING_FOR_SHOP moves the ticket to IN_PROGRESS; every reply increments version. The same user, ticket and key with the same message returns the original reply. Responses are sent with Cache-Control private, no-store.
     */
    post: operations['addSupportReply'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/support/requests/{id}/status': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Reopen a resolved ticket belonging to the authenticated shop
     * @description FEAT-SUP-01 A3. Requires support:request_transition. A shop may only move RESOLVED to OPEN, within 14 days of resolved_at; the reason is stored as a shop reply and never audited. version must be the ticket's current version. Resending the same version and reason after a lost answer returns the original outcome without writing. Operator transitions follow in a later slice. Responses are sent with Cache-Control private, no-store.
     */
    patch: operations['changeSupportRequestStatus'];
    trace?: never;
  };
  '/support/access-grants': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-SEC-02. The shop consents to Ship Dễ support access for one purpose and 1 to 72 hours from now. At most one grant is active per shop; while one is active the answer is 409. The grant is READ_ONLY unless scope READ_WRITE is sent; under READ_ONLY any support request other than GET or HEAD is 403 SUPPORT_READ_ONLY. Writes an audit row. Requires iam:shop_config. */
    post: operations['grantSupportAccess'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/support/access-grants/requests': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-SEC-02 C1. The requests Ship Dễ support made under this shop's support grants, newest first, 20 per page: grant id, method, route template, scope, outcome (ADMITTED or DENIED_READ_ONLY), operator id and time. No request body, query string or parameter value is ever recorded. Requires iam:shop_config. */
    get: operations['listSupportAccessRequests'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/support/access-grants/revoke-active': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-SEC-02. Withdraws the shop's active support access grant now and writes an audit row; 409 when no grant is active. The request takes no body. Requires iam:shop_config. */
    post: operations['revokeSupportAccess'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/drafts/{form_key}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Recoverable form. Slice A1 supports support_request, which needs support:request_create. */
        form_key: 'support_request';
      };
      cookie?: never;
    };
    /**
     * Recover the caller's unexpired draft of a form
     * @description Only the user who saved the draft, in the same shop, can read it. Another user, another shop, a discarded draft and an expired draft all return 404.
     */
    get: operations['getFormDraft'];
    /**
     * Save the caller's draft of a form
     * @description Send version null when no unexpired draft exists, otherwise the version last read. For the draft lifetime after a discard, only a save sending the discarded_version from a DRAFT_DISCARDED answer starts a new draft (any other save gets 409 DRAFT_DISCARDED), so a save sent before the discard cannot recreate it. Each save sets expiry to FORM_DRAFT_TTL_DAYS days after that save (server configuration, 1-90, default 7); read expires_at for the actual expiry.
     */
    put: operations['saveFormDraft'];
    post?: never;
    /**
     * Discard the caller's draft of a form
     * @description Discards only the draft the caller last saw. Send version with the version of that draft, or omit it when no unexpired draft is known; an unexpired draft of any other version is newer and is kept (409 CONFLICT, nothing written). Otherwise returns 204 whether or not a draft existed and keeps a tombstone for the draft lifetime that refuses saves not based on its version (409 DRAFT_DISCARDED on PUT). Repeating a discard that succeeded returns 204 and writes nothing.
     */
    delete: operations['discardFormDraft'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/lists/{list_key}/views': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description List that supports saved views. Any other key returns 404 RESOURCE_NOT_FOUND. */
        list_key: components['parameters']['SavedViewListKey'];
      };
      cookie?: never;
    };
    /**
     * List the caller's own saved views of a list, newest first
     * @description Only views saved by the session user in the session shop, at most 50 per list. A platform session without a shop gets 403.
     */
    get: operations['listSavedListViews'];
    put?: never;
    /**
     * Save a named view of filters, sort, limit and visible columns
     * @description query is checked by the list's own policy exactly as the list route checks its parameters; columns must come from the list's column allowlist. Names are unique per user and list (409 CONFLICT), and a user keeps at most 50 views per list (409 CONFLICT). Field errors name the field only, never the submitted value.
     */
    post: operations['createSavedListView'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/lists/{list_key}/views/{view_id}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description List that supports saved views. Any other key returns 404 RESOURCE_NOT_FOUND. */
        list_key: components['parameters']['SavedViewListKey'];
        /** @description A view of another user or shop, a malformed id and an unknown id all return 404 RESOURCE_NOT_FOUND. */
        view_id: string;
      };
      cookie?: never;
    };
    /**
     * Apply one of the caller's saved views
     * @description Re-validates the stored query and columns against the list's current policy and returns them with query_string in canonical order (page, limit, sort, then filters). A field or value the policy no longer supports returns 400 VALIDATION_ERROR with per-field errors.
     */
    get: operations['applySavedListView'];
    put?: never;
    post?: never;
    /**
     * Delete one of the caller's saved views
     * @description Deleting a view that is already gone returns 404.
     */
    delete: operations['deleteSavedListView'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-webhooks/viettel-post/{account_id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Receive a Viettel Post order status for a live carrier account
     * @description The partner console sends the account webhook secret in TOKEN. Only order identifiers, scan time and status are stored. Duplicate deliveries also receive HTTP 200.
     */
    post: operations['receiveViettelPostStatus'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-webhooks/{account_id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Receive one signed carrier webhook delivery (FEAT-TRK-01)
     * @description Public carrier callback; the per-account HMAC-SHA256 signature is the authentication, and the tenant comes from the account. A per-client-IP rate limit (120 requests per 60 seconds across account IDs) runs before signature verification or database reads and returns 429 RATE_LIMITED with Retry-After when exceeded. The signature covers `v<version>:<timestamp>:<event id or empty>:` followed by the exact body bytes, which are stored unchanged. Initial accounts verify `v1`; after rotation, the current version (e.g. `v2`) verifies while the single previous version remains accepted only until its bounded overlap expiry. A delivery signed more than 300 seconds from server time is a replay. The event id, or the body's SHA-256 when absent, is the per-account dedupe key: a redelivery returns 200 DUPLICATE with the stored event, and the same event id with other bytes is 409.
     */
    post: operations['receiveCarrierWebhook'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/search': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Global search (FEAT-COM-01)
     * @description Search across orders, waybills, batches, cases and transactions with tenant scoping and RBAC enforcement.
     */
    get: operations['globalSearch'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/health/live': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Operational liveness probe (API-FOUND-HEALTH-LIVE)
     * @description Returns 200 when the process is alive without querying downstream dependencies.
     */
    get: operations['getHealthLive'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/health/ready': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Operational readiness probe (API-FOUND-HEALTH-READY)
     * @description Returns 200 when all required infrastructure dependencies (PostgreSQL, Redis, S3) are healthy, or 503 if any dependency is unavailable.
     */
    get: operations['getHealthReady'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/register': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Self-register new merchant and owner user (API-AUTH-REGISTER)
     * @description Accepts a registration with email, phone, or both. Creates a pending owner and merchant in a single transaction only when all submitted contacts are available. For the same inputs, the response is 201 with the same body whether the contacts are new, pending, or already registered, with no account identifiers.
     */
    post: operations['register'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/verify-email': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Verify user email using verification token (API-AUTH-VERIFY-EMAIL)
     * @description Verifies email address using single-use token and activates user if eligible.
     */
    post: operations['verifyEmail'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/verify-phone': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Verify user phone using OTP (API-AUTH-VERIFY-PHONE)
     * @description Verifies phone number using OTP code and activates user if eligible.
     */
    post: operations['verifyPhone'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/verify/resend': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Resend verification token or OTP (API-AUTH-RESEND-VERIFICATION)
     * @description Re-issues a verification token or phone OTP subject to independent rate limits.
     */
    post: operations['resendVerification'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/forgot-password': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Request password reset link (FEAT-AUTH-04) */
    post: {
      parameters: {
        query?: never;
        header?: never;
        path?: never;
        cookie?: never;
      };
      requestBody: {
        content: {
          'application/json': {
            /** @description Email or phone number */
            identifier: string;
            /** @enum {string} */
            channel?: 'email' | 'phone';
          };
        };
      };
      responses: {
        /** @description Link sent */
        200: {
          headers: {
            [name: string]: unknown;
          };
          content?: never;
        };
        /** @description Rate limited */
        429: {
          headers: {
            [name: string]: unknown;
          };
          content?: never;
        };
      };
    };
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/verify-reset-token': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Verify password reset token (FEAT-AUTH-04) */
    post: {
      parameters: {
        query?: never;
        header?: never;
        path?: never;
        cookie?: never;
      };
      requestBody: {
        content: {
          'application/json': {
            token: string;
          };
        };
      };
      responses: {
        /** @description Token valid */
        200: {
          headers: {
            [name: string]: unknown;
          };
          content?: never;
        };
        /** @description Invalid, expired, or consumed token */
        400: {
          headers: {
            [name: string]: unknown;
          };
          content?: never;
        };
        /** @description Account locked */
        403: {
          headers: {
            [name: string]: unknown;
          };
          content?: never;
        };
      };
    };
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/reset-password': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Reset password using token (FEAT-AUTH-04) */
    post: {
      parameters: {
        query?: never;
        header?: never;
        path?: never;
        cookie?: never;
      };
      requestBody: {
        content: {
          'application/json': {
            token: string;
            password: string;
            password_confirm: string;
          };
        };
      };
      responses: {
        /** @description Password updated and sessions revoked */
        200: {
          headers: {
            [name: string]: unknown;
          };
          content?: never;
        };
        /** @description Invalid token or password mismatch */
        400: {
          headers: {
            [name: string]: unknown;
          };
          content?: never;
        };
        /** @description Account locked */
        403: {
          headers: {
            [name: string]: unknown;
          };
          content?: never;
        };
        /** @description Rate limited */
        429: {
          headers: {
            [name: string]: unknown;
          };
          content?: never;
        };
      };
    };
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/login': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Password login (API-AUTH-LOGIN, FEAT-AUTH-03)
     * @description Authenticates with email/Vietnamese phone + password. Identical INVALID_CREDENTIALS response for unknown identifier or wrong password. Non-active statuses are rejected with distinct 403 codes (AUTH_PENDING_VERIFICATION, AUTH_ACCOUNT_SUSPENDED, AUTH_ACCOUNT_DISABLED, AUTH_INVITATION_PENDING). Rate limited per IP and per identifier. OWNER and PLATFORM_ADMIN accounts (shopless included) never get a password-only session: with an active MFA factor the answer is an MFA_REQUIRED challenge, without one it is 403 MFA_ENROLLMENT_REQUIRED carrying a 10-minute setup-scope token that reaches only MFA setup.
     */
    post: operations['login'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/login/otp/request': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Request a login OTP (API-AUTH-LOGIN-OTP-REQUEST, FEAT-AUTH-03)
     * @description Sends a 6-digit login OTP over the verified channel (email or phone). Requires AUTH_LOGIN_OTP_ENABLED. Generic OTP_SENT response; unknown identifiers or unverified channels receive the same response without delivery.
     */
    post: operations['requestLoginOtp'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/login/otp/verify': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Verify a login OTP and issue a session (API-AUTH-LOGIN-OTP-VERIFY, FEAT-AUTH-03)
     * @description Verifies the 6-digit login OTP (5-minute TTL, single use, max 5 wrong attempts) and returns the same session shape as password login.
     */
    post: operations['verifyLoginOtp'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/mfa/status': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Get MFA enrollment and recovery status (API-AUTH-MFA-STATUS, FEAT-AUTH-05) */
    get: operations['getMfaStatus'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/mfa/setup': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Initiate authenticator-app TOTP enrollment (API-AUTH-MFA-SETUP, FEAT-AUTH-05) */
    post: operations['startMfaSetup'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/mfa/setup/verify': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Verify TOTP and activate MFA factor (API-AUTH-MFA-SETUP-VERIFY, FEAT-AUTH-05) */
    post: operations['verifyMfaSetup'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/mfa/challenge/verify': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Verify TOTP login challenge (API-AUTH-MFA-CHALLENGE-VERIFY, FEAT-AUTH-05) */
    post: operations['verifyMfaChallenge'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/mfa/recovery/verify': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Verify recovery code and issue session (API-AUTH-MFA-RECOVERY-VERIFY, FEAT-AUTH-05) */
    post: operations['verifyMfaRecovery'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/auth/mfa/recovery-codes/regenerate': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Regenerate recovery codes (API-AUTH-MFA-RECOVERY-REGENERATE, FEAT-AUTH-05) */
    post: operations['regenerateMfaRecoveryCodes'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/users/{user_id}/mfa/reset': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Admin reset user MFA factor (API-AUTH-MFA-ADMIN-RESET, FEAT-AUTH-05) */
    post: operations['adminResetUserMfa'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/permissions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List platform capability permissions catalog (FEAT-RBAC-01) */
    get: operations['listPermissions'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/roles': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List system and custom roles for tenant (FEAT-RBAC-01) */
    get: operations['listRoles'];
    put?: never;
    /** Create a custom role for tenant (FEAT-RBAC-01) */
    post: operations['createRole'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/roles/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Get detailed role definition by id (FEAT-RBAC-01) */
    get: operations['getRoleById'];
    put?: never;
    post?: never;
    /** Delete an unassigned custom role (FEAT-RBAC-01) */
    delete: operations['deleteRole'];
    options?: never;
    head?: never;
    /** Update custom role definition (FEAT-RBAC-01) */
    patch: operations['updateRole'];
    trace?: never;
  };
  '/users': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List merchant users (API-USR-LIST, FEAT-USR-02, FEAT-RBAC-02, FEAT-COM-02)
     * @description Returns one page of the authenticated tenant's users. FEAT-COM-02 A3b adopts the shared list parameters: the list is always paged (limit 20 when none is sent), sorts by an allowlisted field with id ascending as the tie-breaker, and filters by exact role or status. Without sort the newest user comes first. Rows and meta.total share the tenant and filter predicate and one snapshot. Unknown, repeated or malformed parameters return 400 VALIDATION_ERROR.
     */
    get: operations['listUsers'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/users/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Get user details (API-USR-GET, FEAT-USR-02) */
    get: operations['getUser'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Update user profile and scopes (API-USR-UPDATE, FEAT-USR-02) */
    patch: operations['updateUser'];
    trace?: never;
  };
  '/users/{id}/scopes': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Get user scope assignments (API-USR-GET-SCOPES, FEAT-RBAC-02) */
    get: operations['getUserScopes'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Update user scope assignments (API-USR-UPDATE-SCOPES, FEAT-RBAC-02) */
    patch: operations['updateUserScopes'];
    trace?: never;
  };
  '/users/{id}/suspend': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Suspend user account (API-USR-SUSPEND, FEAT-USR-02) */
    post: operations['suspendUser'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/users/{id}/activate': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Reinstate suspended user (API-USR-ACTIVATE, FEAT-USR-02) */
    post: operations['activateUser'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/users/{id}/deactivate': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Deactivate user account (API-USR-DEACTIVATE, FEAT-USR-02) */
    post: operations['deactivateUser'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/users/check-scope': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Check user scope authorization (API-USR-CHECK-SCOPE, FEAT-USR-01) */
    post: operations['checkUserScope'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/invitations': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List user invitations for merchant (API-USR-INVITE-LIST, FEAT-USR-01)
     * @description Requires the live `iam:manage_users` grant (403 otherwise). Invitee `email` and `phone` are masked unless the caller holds `pii:unmask`.
     */
    get: operations['listInvitations'];
    put?: never;
    /** Send team member invitation (API-USR-INVITE-SEND, FEAT-USR-01) */
    post: operations['createInvitation'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/invitations/{id}/resend': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Resend user invitation (API-USR-INVITE-RESEND, FEAT-USR-01) */
    post: operations['resendInvitation'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/invitations/{id}/cancel': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Cancel pending user invitation (API-USR-INVITE-CANCEL, FEAT-USR-01) */
    post: operations['cancelInvitation'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/invitations/verify': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Public verification of invitation token (API-USR-INVITE-VERIFY, FEAT-USR-01)
     * @description Token is sent in the JSON body, never in the URL, so access logs, proxies and Referer never retain the plaintext secret (SECURITY-NFR / AC-USR-01-18).
     */
    post: operations['verifyInvitation'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/invitations/accept': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Public acceptance of invitation and account setup (API-USR-INVITE-ACCEPT, FEAT-USR-01) */
    post: operations['acceptInvitation'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Get current authenticated user profile and preferences (FEAT-PRO-01) */
    get: operations['getMe'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Update current authenticated user profile (FEAT-PRO-01)
     * @description A phone change (security-1208 review P1-2) needs current_password, or MFA verified within the fresh window on this session (REAUTH_REQUIRED / INVALID_CURRENT_PASSWORD otherwise). The number is stored in the 0… form; +84… and 0… are the same number for uniqueness. The new number starts unverified (phone_verified false) so it cannot receive login or password-reset OTPs until POST /me/phone/verify confirms the code sent to it. The change revokes the user's other sessions and voids phone codes issued earlier, in the same transaction as the PROFILE_PHONE_CHANGED audit row. Sending the current number again is not a change.
     */
    patch: operations['updateMe'];
    trace?: never;
  };
  '/me/phone/verification': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Send an OTP to the caller's own unverified phone (FEAT-PRO-01, security-1208 P1-2)
     * @description Voids earlier unconsumed verification codes and sends a new one. Same cooldown and hourly cap as resend-verification.
     */
    post: operations['requestMyPhoneVerification'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/phone/verify': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Confirm the OTP sent to the caller's own phone (FEAT-PRO-01, security-1208 P1-2)
     * @description Sets phone_verified_at only if the phone is still the number the code was sent to, and writes a PROFILE_PHONE_VERIFIED audit row. Five wrong codes void the code.
     */
    post: operations['verifyMyPhone'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/me/preferences': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Get current user personal preferences (FEAT-PRO-01) */
    get: operations['getMyPreferences'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /** Update current user personal preferences (FEAT-PRO-01) */
    patch: operations['updateMyPreferences'];
    trace?: never;
  };
  '/sessions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List active sessions for current user (API-SESSION-LIST, FEAT-AUTH-06)
     * @description Returns all sessions for the authenticated user within the merchant tenant.
     *     Sessions expired by inactivity (30 days) or absolute lifetime (90 days) are
     *     marked EXPIRED. The current session is marked with is_current=true.
     */
    get: operations['listSessions'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/sessions/{sessionId}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    /**
     * Revoke a single session (API-SESSION-REVOKE, FEAT-AUTH-06)
     * @description Revokes the specified session. Idempotent: revoking an already-revoked
     *     session returns success. Requires ownership (same user).
     */
    delete: operations['revokeSession'];
    options?: never;
    head?: never;
    /**
     * Update session last activity (heartbeat) (API-SESSION-HEARTBEAT, FEAT-AUTH-06)
     * @description Updates the last_active_at timestamp for the current session only.
     *     Returns 403 if session is not ACTIVE or not owned by caller.
     */
    patch: operations['heartbeatSession'];
    trace?: never;
  };
  '/sessions/revoke-all': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Revoke all sessions for current user (API-SESSION-REVOKE-ALL, FEAT-AUTH-06)
     * @description Revokes all active sessions for the authenticated user. Optionally includes
     *     the current session (logout everywhere). Returns count of revoked sessions.
     */
    post: operations['revokeAllSessions'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shops': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List authorized shops (FEAT-ORG-01) */
    get: operations['listShops'];
    put?: never;
    post: operations['createShop'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shops/profile': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Get current shop profile (FEAT-ORG-01)
     * @description Returns the legal, billing and operating defaults of the caller's authorized shop.
     */
    get: operations['getShopProfile'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Update current shop profile (FEAT-ORG-01)
     * @description Updates legal, billing and operating defaults. Requires iam:shop_config capability.
     */
    patch: operations['updateShopProfile'];
    trace?: never;
  };
  '/shops/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Get shop profile by ID (FEAT-ORG-01)
     * @description Returns the shop profile by ID with strict server-side tenant scoping.
     */
    get: operations['getShopById'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Update shop profile by ID (FEAT-ORG-01)
     * @description Updates shop profile by ID with strict server-side tenant scoping and permission enforcement.
     */
    patch: operations['updateShopById'];
    trace?: never;
  };
  '/branches': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List branches (FEAT-ORG-02, FEAT-COM-02)
     * @description Returns branches for the authenticated tenant, filtered by the caller's store_scopes when scoped (an entry is a branch ID or code; an empty scope returns none). FEAT-COM-02 A3a adds optional paging and sort to the existing status filter. Paging applies only when page or limit is sent; otherwise every authorized branch is returned and meta.limit is null. Rows and meta.total share the tenant, scope and filter predicate and one snapshot. Without sort the default branch comes first, then the oldest; every order ends with id ascending. Unknown, repeated or malformed parameters return 400 VALIDATION_ERROR.
     */
    get: operations['listBranches'];
    put?: never;
    /**
     * Create branch (FEAT-ORG-02)
     * @description Creates a new branch under the merchant. Requires iam:shop_config capability.
     */
    post: operations['createBranch'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/branches/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Get branch by ID (FEAT-ORG-02)
     * @description Returns branch details by ID with tenant and store scope enforcement.
     */
    get: operations['getBranchById'];
    put?: never;
    post?: never;
    /**
     * Delete branch (FEAT-ORG-02)
     * @description Deletes branch by ID. Requires iam:shop_config capability. Default branch cannot be deleted.
     */
    delete: operations['deleteBranch'];
    options?: never;
    head?: never;
    /**
     * Update branch (FEAT-ORG-02)
     * @description Updates branch information. Requires iam:shop_config capability.
     */
    patch: operations['updateBranch'];
    trace?: never;
  };
  '/branches/{id}/activity': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read the recorded history of a current branch (FEAT-COM-07)
     * @description Requires live branch-read permission, current branch scope and audit:view on every page.
     */
    get: operations['listBranchActivity'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/branches/{id}/activate': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Activate branch (FEAT-ORG-02)
     * @description Sets branch status to ACTIVE. Requires iam:shop_config capability.
     */
    post: operations['activateBranch'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/branches/{id}/deactivate': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Deactivate branch (FEAT-ORG-02)
     * @description Sets branch status to INACTIVE. Default branch cannot be deactivated. Requires iam:shop_config capability.
     */
    post: operations['deactivateBranch'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/warehouses': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List warehouses (FEAT-WH-01, FEAT-COM-02)
     * @description List the caller's authorized warehouses within the session merchant. Results are limited to the caller's warehouse_scopes (an entry is a warehouse ID or code); `*` grants every warehouse and an empty scope returns none, whatever other permission the caller holds. FEAT-COM-02 A1 adds optional paging, a status filter and sort. Paging applies only when page or limit is sent; otherwise every authorized row is returned and meta.limit is null. Rows and meta.total share the tenant, scope and filter predicate and one snapshot. Without sort the default warehouse comes first, then the oldest; every order ends with id ascending. Unknown, repeated or malformed parameters return 400 VALIDATION_ERROR.
     */
    get: operations['listWarehouses'];
    put?: never;
    /**
     * Create a new warehouse (FEAT-WH-01)
     * @description Creates a warehouse with pickup/return address, schedule, contacts, and printer defaults. Requires iam:shop_config.
     */
    post: operations['createWarehouse'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/warehouses/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Get warehouse by ID (FEAT-WH-01)
     * @description Returns warehouse detail with strict server-side tenant scoping and warehouse_scopes evaluation.
     */
    get: operations['getWarehouseById'];
    put?: never;
    post?: never;
    /**
     * Deactivate warehouse (FEAT-WH-01)
     * @description Deactivates a warehouse. Requires iam:shop_config.
     */
    delete: operations['deactivateWarehouse'];
    options?: never;
    head?: never;
    /**
     * Update warehouse by ID (FEAT-WH-01)
     * @description Updates warehouse attributes. Requires iam:shop_config.
     */
    patch: operations['updateWarehouseById'];
    trace?: never;
  };
  '/warehouses/{id}/default': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Set warehouse as default (FEAT-WH-01)
     * @description Sets warehouse as default pickup warehouse. Requires iam:shop_config.
     */
    post: operations['setDefaultWarehouse'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/imports/templates/{templateType}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Download an import template (FEAT-COM-04 Slice A1)
     * @description Returns the branches or warehouses template in CSV. Other templates and formats return 400.
     */
    get: operations['downloadImportTemplate'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/imports/upload': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Upload a branch or warehouse CSV for validation (FEAT-COM-04)
     * @description Stores the file privately, records its SHA-256 checksum and validates it in the background. Requires iam:shop_config. An identical checksum returns the existing import with 200 and binds a new Idempotency-Key to it without creating a revision. Reusing a key with different content returns 409 IDEMPOTENCY_CONFLICT.
     */
    post: operations['uploadImport'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/imports/source-orders': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Stage a source-order CSV as a revision with every row and its lineage (FEAT-IMP-03 Slice A2)
     * @description Requires a shop session with order:view_create; 401 and 403 are answered before any problem with the body. The body is read and checked exactly as profileSourceOrderImport does; a file that is not template v1 returns 400 and stores nothing. Otherwise the file is stored privately and one revision is created with every data row, its raw template cells and their hash: BLOCKED when any row has an ERROR issue, else STAGED. The same bytes sent again by the same shop return 200 with the stored revision unchanged; a new revision returns 201. Nothing is promoted. A U+0000 character returns 400 with content INVALID_ENCODING; a file name that is missing or not .csv returns 400 with a file_name field code. The response never carries a cell value or column name.
     */
    post: operations['stageSourceOrderImport'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/imports/source-orders/profile': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Profile a source-order CSV against the canonical template (FEAT-IMP-03 Slice A1)
     * @description Requires a shop session with order:view_create. Reads the file against template v1 and returns per-field completeness, row counts, the expected COD total of valid cells and the first 200 issues in row order; nothing is stored. An issue names the row, the field and a code, never the submitted value. A file that is not template v1 (unreadable CSV, unknown, duplicate or missing required column, no data row) returns 400 VALIDATION_ERROR with a content field code. A body that is not text/csv (optionally charset=utf-8) or is compressed returns 415, invalid UTF-8 400, and a file above the import size limit 413, all in the canonical envelope. Session and access are decided first: 401 and 403 are answered before any problem with the body.
     */
    post: operations['profileSourceOrderImport'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/imports': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List imports of the selected template (FEAT-COM-04) */
    get: operations['listImports'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/imports/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Get an import with mapping, preview rows and revisions (FEAT-COM-04 Slice A1) */
    get: operations['getImport'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/imports/{id}/promote': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Promote the latest staged branch or warehouse import (FEAT-COM-04)
     * @description All-or-nothing. Requires iam:shop_config and the corresponding store or warehouse scope for every row and any displaced default. Marks the revision PROMOTED and earlier promoted revisions of the same template SUPERSEDED, and writes an IMPORT_PROMOTED audit entry. A transaction that keeps losing a lock conflict (for example with a concurrent role deletion) after retries answers a retryable 409 CONFLICT.
     */
    post: operations['promoteImport'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/imports/{id}/rows': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** List durable row results (FEAT-COM-04 Slice A1) */
    get: operations['listImportRows'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/imports/{id}/issues/export': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** Export row issues as CSV (FEAT-COM-04 Slice A1) */
    get: operations['exportImportIssues'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bulk-actions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Run one action on many users, branches or warehouses (FEAT-COM-03 Slices A1-A4)
     * @description Activates or suspends up to BULK_ACTION_MAX_ITEMS users of the caller's shop (iam:manage_users). Each item is checked for tenant, store and warehouse scope and the single-user status rules, and gets its own outcome. Suspension requires confirm true and a nonblank params.reason (BR-USR-07), revokes the user's sessions and audits the reason only as [REDACTED]. assign_scopes replaces each supplied scope list; a non-owner caller may grant only scopes it holds (per-item PRIVILEGE_ESCALATION_DENIED otherwise), and only an OWNER changes an OWNER. export_csv changes nothing: each selected user in the caller's shop and scope succeeds and data.csv holds one RFC 4180 row per succeeded user (CRLF line ends, header row first, masked name, email and phone, opaque scope names redacted, formula-like cells prefixed with an apostrophe); others fail with ITEM_NOT_FOUND or SCOPE_FORBIDDEN. Every delivered export writes one USERS_BULK_EXPORTED audit row. A keyed replay rebuilds data.csv from current rows of the users that still pass the caller's current scope; the stored batch holds outcomes only. branches and warehouses (Slice A4, iam:shop_config) take activate, deactivate and export_csv; assign_scopes is users only (VALIDATION_ERROR, code INVALID_ACTION). Each row is checked for tenant (ITEM_NOT_FOUND) and for the caller's store (branches) or warehouse (warehouses) grant, resolved by id or code as order scope does; the system Owner is unscoped (SCOPE_FORBIDDEN otherwise). deactivate needs confirm true but no reason, and never deactivates the default row (CANNOT_DEACTIVATE_DEFAULT_BRANCH or CANNOT_DEACTIVATE_DEFAULT_WAREHOUSE). A row already in the requested status succeeds with data.note ALREADY_ACTIVE or ALREADY_INACTIVE and no audit; each changed row writes one BRANCH_ACTIVATED, BRANCH_DEACTIVATED, WAREHOUSE_ACTIVATED or WAREHOUSE_DEACTIVATED audit. Their exports write one BRANCHES_BULK_EXPORTED or WAREHOUSES_BULK_EXPORTED audit. Any other entity_type returns 400 UNSUPPORTED_BULK_ENTITY. Once bulk request handling starts (guards, validation and execution), error bodies carry meta.correlation_id equal to the X-Correlation-Id response header. Malformed JSON rejected by the body parser before routing is outside this guarantee. A repeated idempotency key with the same body returns the stored result, rechecked against the caller's current scope; with a different body it returns 409 IDEMPOTENCY_CONFLICT.
     */
    post: operations['runBulkAction'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/overview': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Shop registry and account counts for platform administrators
     * @description Shopless platform sessions that passed MFA only (403 MFA_REQUIRED otherwise). Inclusive Asia/Ho_Chi_Minh calendar dates, up to 93 days. Weeks start on Monday. Only registration counts are windowed.
     */
    get: operations['getAdminOverview'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/entitlements/carrier-performance': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    /** Read effective shop access */
    get: operations['getShopEntitlement'];
    /** Set shop access with an audited reason */
    put: operations['setShopEntitlement'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/entitlements': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    /** List every catalog capability of a shop with its default, override and expiry (FEAT-ADM-06) */
    get: operations['listShopCapabilities'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/entitlements/{capability}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
        capability: components['schemas']['ShopCapabilityId'];
      };
      cookie?: never;
    };
    get?: never;
    /** Override one capability of a shop, optionally until an expiry, with reason, note and audit (FEAT-ADM-06) */
    put: operations['setShopCapability'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/limits': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    /** Read a shop's resource limits with current usage (FEAT-ADM-06) */
    get: operations['getShopLimits'];
    /** Set a shop's resource limits with reason, note and audit; lowering below usage only blocks new additions (FEAT-ADM-06) */
    put: operations['setShopLimits'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/security': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    /** Read shop security settings and users (FEAT-ADM-07) */
    get: operations['getShopSecurity'];
    /** Change shop security settings with an audited reason */
    put: operations['setShopSecurity'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/sessions/revoke': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Force sign-out of every session of the shop, or of one user */
    post: operations['revokeShopSessions'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/users/{user_id}/mfa-reset': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
        user_id: string;
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Reset a shop user's MFA, sign the user out and require enrollment */
    post: operations['resetShopUserMfa'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List all shops (admin) (API-ADMIN-SHOP-LIST, FEAT-AUTH-02)
     * @description Active, shopless platform administrator whose session passed MFA (403 MFA_REQUIRED otherwise).
     */
    get: operations['listAdminShops'];
    put?: never;
    /**
     * Admin-created shop account (API-ADMIN-SHOP-CREATE, FEAT-AUTH-02)
     * @description Platform operator provisions initial shop owner account without exposing public self-registration. The operator's session must have passed MFA (403 MFA_REQUIRED otherwise).
     */
    post: operations['createAdminShop'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-capabilities': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-CAR-06. Effective capabilities per connected carrier account, for the same audience and account scope as listCarrierAccounts. Evidence recorded for the account in its own environment wins; otherwise the catalog default from the carrier capability matrix applies with source CATALOG_DEFAULT and observed_at null. AUTHENTICATE and SHOP_ACCESS appear only once recorded. verified_for_account is true only for recorded SUPPORTED evidence at VERIFIED_OFFICIAL or VERIFIED_PARTNER from an account-observed source (CONNECTION_TEST, CARRIER_CALL or PARTNER_CONFIRMATION); public documentation never verifies an account. No carrier is called to answer this request. */
    get: operations['listCarrierCapabilities'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-catalog/carriers': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Danh mục hãng vận chuyển
     * @description Returns list of canonical carriers registered in the platform catalog.
     */
    get: operations['listCarriers'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-catalog/carriers/{code}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Chi tiết hãng vận chuyển và danh sách dịch vụ
     * @description Returns carrier details and associated services for a canonical code or supported alias.
     */
    get: operations['getCarrierDetail'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-catalog/statuses': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Danh mục trạng thái chuẩn hóa
     * @description Returns canonical shipment statuses distinguishing command execution from operational lifecycle.
     */
    get: operations['listCanonicalStatuses'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-catalog/fee-components': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Danh mục thành phần phí chuẩn hóa
     * @description Returns canonical fee component definitions with category, VAT applicability, and refundability flags.
     */
    get: operations['listFeeComponents'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-catalog/compatibility': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Danh mục ánh xạ tương thích raw-to-canonical
     * @description Returns raw-to-canonical compatibility mappings for carrier aliases, status codes, and fee keys.
     */
    get: operations['listCompatibilityMappings'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-accounts/{id}/credential/rotate': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-CAR-05. Stores a new credential version in the vault, erases the previous version and moves the account to TESTING until a connection test verifies it. Requires a built-in owner with connect permission and fresh MFA. The same Idempotency-Key and body replay the original result; a changed body returns 409 IDEMPOTENCY_CONFLICT. An account that is not TESTING, ACTIVE, DEGRADED, EXPIRED or INVALID (for example REVOKED) returns 409 CARRIER_ACCOUNT_STATE_CONFLICT. An invalid or past expires_at returns 400 VALIDATION_ERROR naming the field. The credential is never returned or logged. A body that is not UTF-8 JSON returns 400 and one over 8 KiB returns 413, both in the canonical envelope. */
    post: operations['rotateCarrierCredential'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-accounts/{id}/credential/revoke': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-CAR-05. Erases every stored version of the account's credential and moves the account to the terminal REVOKED state. Requires a built-in owner with connect permission and fresh MFA. Repeating the call on a revoked account changes nothing and returns the same state. */
    post: operations['revokeCarrierCredential'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-accounts/{id}/webhook-secret/reveal': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Reveal the current derived webhook signing secret for a carrier account (FEAT-TRK-01 A2b)
     * @description FEAT-TRK-01 Slice A2b (AC-TRK-01-07). Derives on demand and returns the current versioned HMAC-SHA256 webhook signing secret (64 lowercase hex chars = 32 raw bytes) for a merchant-scoped carrier account. Requires a live built-in shop OWNER session with connect permission and fresh MFA step-up. Responds with `Cache-Control: private, no-store` and no ETag; never stores plaintext secrets and never writes secret material to logs, errors, audits or list/read models. Cross-merchant or unknown IDs return 404 CARRIER_ACCOUNT_NOT_FOUND without leaking foreign IDs in audit logs. Revoked or draft accounts return 409 CARRIER_ACCOUNT_STATE_CONFLICT.
     */
    post: operations['revealCarrierWebhookSecret'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-accounts/{id}/webhook-secret/rotate': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Rotate a carrier account's webhook signing secret with bounded overlap (FEAT-TRK-01 A2b)
     * @description FEAT-TRK-01 Slice A2b (AC-TRK-01-07). Atomically advances the account's webhook secret version (e.g. `v1` to `v2`), records bounded previous-key overlap expiry (0 to 86400 seconds, default 3600; 0 immediately invalidates the previous key), writes an idempotency receipt and redacted audit log, and derives the new secret on demand from the vault without storing plaintext. Requires a live built-in shop OWNER session with connect permission, fresh MFA step-up and an Idempotency-Key header. Retrying with the same Idempotency-Key and body replays the committed result without advancing the version or extending old validity; a different body or account returns 409 IDEMPOTENCY_CONFLICT, and replaying a key superseded by a newer rotation returns 409 CARRIER_ACCOUNT_STATE_CONFLICT. Responds with `Cache-Control: private, no-store` and no ETag.
     */
    post: operations['rotateCarrierWebhookSecret'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/carrier-catalog/revisions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Phiên bản danh mục hãng vận chuyển (quản trị nền tảng)
     * @description FEAT-ADM-01. Read-only inventory of carrier catalog revisions for Ship Dễ platform operators (an active PLATFORM_ADMIN user without a shop). Lists every revision present in any catalog table, newest identifier first (descending database order), at most 100, with row counts per table and the live revision tenants read. A request body is ignored. Responses carry Cache-Control private, no-store.
     */
    get: operations['listAdminCarrierCatalogRevisions'];
    put?: never;
    /**
     * Tạo phiên bản nháp danh mục từ phiên bản đang dùng (quản trị nền tảng)
     * @description FEAT-ADM-01 A2 (D7, D8, D11). Copies every row of the live revision into a new draft revision. The identifier is CATALOG-YYYY-MM-DD, a real date sorting after the live revision, unused in every catalog table. Tenant reads keep serving the live revision. Writes the platform audit row PLATFORM_CARRIER_CATALOG_DRAFT_CREATED. The body is read as UTF-8 application/json, at most 4096 bytes, and validated after authorization.
     */
    post: operations['createAdminCarrierCatalogDraft'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/carrier-catalog/revisions/{revision}/{kind}/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Sửa một dòng của phiên bản nháp danh mục (quản trị nền tảng)
     * @description FEAT-ADM-01 A2 (D9-D11). Changes editable fields of one row of a DRAFT revision. The body names at least one editable field of the kind and nothing else; a mapping takes disposition and canonical_code together (UNMAPPED with null, or MAPPED with a code present in the same draft for its domain). 404 for an unknown kind, malformed revision, non-UUID id or a row not in the draft; 409 CATALOG_REVISION_NOT_EDITABLE for a revision that is not a draft, including the live one. Writes PLATFORM_CARRIER_CATALOG_ROW_UPDATED with the changed fields before and after.
     */
    patch: operations['editAdminCarrierCatalogDraftRow'];
    trace?: never;
  };
  '/admin/carrier-catalog/revisions/{revision}/publish': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Công bố phiên bản nháp danh mục (quản trị nền tảng)
     * @description FEAT-ADM-01 A3. Publishes a complete draft whose source is still live. The draft becomes immutable, tenant reads switch atomically, and one platform audit records the change. Repeating the command for a published draft returns its original publication, even after a successor is live. 404 RESOURCE_NOT_FOUND for a malformed or unregistered revision. 409 CATALOG_DRAFT_STALE when another revision replaced its source, or CATALOG_DRAFT_INCOMPLETE when the draft does not contain a complete and consistent copy of the source row set. The UTF-8 JSON body is an empty object of at most 4096 bytes.
     */
    post: operations['publishAdminCarrierCatalogDraft'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-address-mappings/resolve': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Resolve canonical administrative codes to one carrier's identifiers (FEAT-ADR-02)
     * @description Requires order:view_create in the session's shop. Reads platform reference data only; nothing is persisted and no carrier is called. The mapping version effective at `at` (default: now) is the one whose range contains it; a code missing from that version is NOT_MAPPED and is never substituted from another version, level or carrier.
     */
    get: operations['resolveCarrierAddressMapping'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-accounts': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-CAR-02. Redacted metadata of connected accounts, visible only to owners and principals allowed to connect in the same scope (D2). Credentials and vault references are never returned. Sent with Cache-Control private, no-store and no ETag. */
    get: operations['listCarrierAccounts'];
    put?: never;
    /** @description FEAT-CAR-02. Saves the credential in the vault and queues a connection test in one commit. The same Idempotency-Key and body replay the original command; a changed body returns 409 IDEMPOTENCY_CONFLICT. When no test consumer can service the environment the call returns 503 CARRIER_VERIFICATION_UNAVAILABLE and saves nothing (D1); an already accepted key still replays. A request missing the header or required fields gets 400 VALIDATION_ERROR listing each missing name (D11); a body that is not JSON gets 400 and one over 16 KB gets 413 PAYLOAD_TOO_LARGE. J&T always and Viettel Post outside live mode return 409 PARTNER_CONFIRMATION_REQUIRED with manual guidance; nothing, including the credential, is read or saved. An ACTION request reuses FEAT-CAR-03 authorization (built-in owner or explicitly delegated operations manager with iam:grant_action_permission and active scopes, plus fresh MFA — 403 MFA_FRESH_AUTH_REQUIRED otherwise) and is stored as a request only. */
    post: operations['connectCarrierAccount'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-accounts/{id}/permission-profile': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /** @description Set the shop's requested profile for this connected account. Requires a built-in owner with grant-action permission and fresh MFA. Repeating the current profile has no effect. Carrier verification and command authorization are independent. */
    put: operations['setCarrierPermissionProfile'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-accounts/{id}/test': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-CAR-04 A1, FEAT-CAR-11, FEAT-CAR-12, FEAT-CAR-13. Authenticates a connected GHN account or, in live mode, a Viettel Post inventory, a provisioned J&T account using a signed fee inquiry or a GHTK account with its shop token. Missing J&T platform credentials return 503 CARRIER_VERIFICATION_UNAVAILABLE with enterprise certification pending. Uses the account's stored credential and records the outcome and the capabilities the probe exercised. Success moves TESTING to ACTIVE; a rejected credential or unreachable declared shop moves TESTING to INVALID; timeouts, provider outages and rate limits keep the state. The same Idempotency-Key replays the recorded result; reuse for another account or command returns 409 IDEMPOTENCY_CONFLICT. A new test of the same account within 30 seconds returns 429 CARRIER_TEST_RATE_LIMITED with Retry-After. Foreign, missing and out-of-scope accounts return the same 404. An environment without a configured provider endpoint or a missing GHTK platform partner code returns 503 CARRIER_VERIFICATION_UNAVAILABLE and records nothing. GHTK verifies AUTHENTICATE only. */
    post: operations['testCarrierAccount'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-accounts/{id}/fallback': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Show, per capability, whether the carrier API can be used or which manual/file fallback applies (FEAT-CAR-09)
     * @description Requires a shop session and iam:carrier_catalog:read. The account must belong to the session shop and lie inside the caller's carrier-account and warehouse scope; a foreign, missing or out-of-scope account returns the same 404. Unsupported evidence (partner confirmation required or unverified) is reported separately from an account that is unavailable (BR-AVL-02).
     */
    get: operations['getCarrierAccountFallback'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/rate-contract-documents': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-RATE-01. Contract documents of the session shop, newest first. Owners see every carrier account; other readers only accounts in their carrier-account grants, and an empty grant list returns an empty page (D2). Storage bucket and key are never returned. GET responses carry Cache-Control private, no-store and no ETag. */
    get: operations['listRateContractDocuments'];
    put?: never;
    /** @description FEAT-RATE-01. Stores one PDF privately under the shop's storage prefix and registers it as a DRAFT contract document for a carrier account in scope. MIME type is derived from the bytes; active PDF content is refused. The same Idempotency-Key and body return the stored document with 200; a changed body returns 409 IDEMPOTENCY_CONFLICT. A version label already used for the account returns 409 CONTRACT_VERSION_EXISTS. A foreign or out-of-scope account returns 404. A body that is not UTF-8 JSON (any other media type, an unsupported Content-Encoding or malformed JSON) returns 400; a body over the size limit, decoded size for gzip, deflate or br, returns 413 PAYLOAD_TOO_LARGE. Both carry meta.correlation_id. */
    post: operations['registerRateContractDocument'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/rate-contract-documents/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-RATE-01. One contract document. Foreign, missing and out-of-scope IDs return the same 404 RATE_CONTRACT_DOCUMENT_NOT_FOUND. GET responses carry Cache-Control private, no-store and no ETag. */
    get: operations['getRateContractDocument'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/raw-imports': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-IMP-01. Raw statement file metadata of the session tenant, newest first. Requires reconciliation:import_settlement_bank. The storage location is never returned. */
    get: operations['listRawImports'];
    put?: never;
    /** @description FEAT-IMP-01. Stores the exact request bytes privately with a SHA-256 checksum. The record and its object are immutable. The same bytes for the same tenant and source type return the held record with 200 and duplicate true (D6). A .xlsx must carry the ZIP signature. Bodies over MAX_IMPORT_FILE_SIZE_BYTES get 413 FILE_TOO_LARGE; a body that is not application/octet-stream gets 415. */
    post: operations['uploadRawImport'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/raw-imports/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-IMP-01. A foreign, missing or malformed ID returns the same 404 RAW_IMPORT_NOT_FOUND. */
    get: operations['getRawImport'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/raw-imports/{id}/content': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-IMP-01 Slice A2. The exact stored bytes of a raw statement file, sent only after they re-hash to the recorded SHA-256 and size (D11). Requires reconciliation:import_settlement_bank; every download writes one RAW_IMPORT_DOWNLOADED audit row. A changed, truncated or missing object answers 500 RAW_IMPORT_INTEGRITY_FAILED (not retryable) and writes a RAW_IMPORT_INTEGRITY_FAILED audit row; an unreachable store (any error other than NoSuchKey or an empty body) answers 503 STORAGE_UNAVAILABLE. If the required audit row cannot be written the answer is a retryable 503 SERVICE_UNAVAILABLE and no byte is sent. A foreign, missing, malformed or undecodable ID returns the same 404 RAW_IMPORT_NOT_FOUND. No ETag is sent, so no 304 is reachable; a request body is ignored. */
    get: operations['downloadRawImport'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/raw-imports/{id}/supersede': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-IMP-01 Slice A3. Replaces the current raw statement file {id} with an already uploaded corrected file of the same tenant and source type (D15). The stored files never change; an append-only link gives the replacement the next revision of the lineage and writes one RAW_IMPORT_SUPERSEDED audit row. Requires reconciliation:import_settlement_bank; the body is read only after 401/403. The exact link sent again answers 200 with replayed true and writes nothing. A foreign, missing, malformed or undecodable ID on either side returns 404 RAW_IMPORT_NOT_FOUND. Conflicts (409): RAW_IMPORT_SOURCE_TYPE_MISMATCH, RAW_IMPORT_ALREADY_SUPERSEDED, RAW_IMPORT_ALREADY_IN_LINEAGE, RAW_IMPORT_LINEAGE_FULL (100 revisions) and retryable RAW_IMPORT_LINEAGE_CONFLICT. */
    post: operations['supersedeRawImport'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/raw-imports/{id}/lineage': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-IMP-01 Slice A3. The revision of raw statement file {id} and its whole lineage, oldest first (D16). A file never replaced is revision 1 and current. A superseded file stays readable and downloadable. A foreign, missing, malformed or undecodable ID returns 404 RAW_IMPORT_NOT_FOUND; a request body is ignored. */
    get: operations['getRawImportLineage'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-isolation/circuits': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-CAR-08. Read-only circuit state of the carrier accounts in the caller's scope, with the same audience and rows as listCarrierAccounts. Each account lists only its open, half-open or busy capability circuits; an empty list means every circuit is closed and idle. State is per API process (D1). Responses are live state and never cacheable: Cache-Control is private, no-store, no ETag is sent and conditional requests are not honoured (D8). */
    get: operations['listCarrierCircuits'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/addresses/normalize/preview': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Match Vietnamese province, district and ward text to canonical administrative units (FEAT-ADR-01)
     * @description Requires order:view_create in the session's shop. Read-only and deterministic: nothing is persisted and no external service is called. More than one candidate sets requires_confirmation (BR-ADR-01); the caller must not pick one automatically.
     */
    post: operations['previewAddressNormalization'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipping-options/serviceability': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Route, service, parcel, COD and restricted-goods eligibility per connected account and service (FEAT-AVL-01)
     * @description Requires shipment:quote_carrier in the session's shop. Evaluates every connected account the caller may use (at most 20) against each active catalog service of its carrier. Local rules decide account state, unconfirmed capability (PARTNER_CONFIRMATION_REQUIRED), missing address levels and rule violations; only a carrier answer can make an option AVAILABLE (BR-AVL-01), and a timeout or outage is UNKNOWN_ERROR, never UNSUPPORTED (BR-AVL-02). The check itself persists nothing; as on every session-authenticated route, the session guard may record an expired session as EXPIRED before answering 401. Options are ordered by account creation, then service code; an empty list when no account is in scope.
     */
    post: operations['checkServiceability'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/orders': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the shop's source orders inside the reader's scope (FEAT-SRC-01 A2)
     * @description Requires order:view. Only orders of the session's shop inside the reader's warehouse and branch scope are listed, newest first (created_at, then id); scope applies before paging and an empty scope gives an empty page. Page numbers are offsets into the current result, so pages are consistent only while the set of matching orders is unchanged: an order created or deleted between two requests shifts later pages, so a row can repeat or be skipped, whatever the filters (created_to does not freeze today's orders). Phones are masked unless the reader holds pii:unmask; the address line is never listed. Unknown, repeated or malformed parameters return 400 VALIDATION_ERROR without echoing values. Sent with Cache-Control private, no-store and no ETag. A request body is not read: an oversized one returns 413 PAYLOAD_TOO_LARGE and an unsupported charset 415 UNSUPPORTED_MEDIA_TYPE, in the same envelope.
     */
    get: operations['listOrders'];
    put?: never;
    /**
     * Create a manual source order for the authenticated shop (FEAT-SRC-01)
     * @description Requires order:view_create and a warehouse (and optional branch) grant over the sender warehouse; tenant-wide search does not grant a write. The address text is stored as entered. FEAT-ADR-01 A2: the text is matched against the active reference version. One candidate is stored as its canonical codes; several are refused with 400 VALIDATION_ERROR (address.canonical / CONFIRMATION_REQUIRED) unless address.canonical names one of them; no match stores the text only. A choice for an older version is REFERENCE_CHANGED and one that is not a candidate for the text is NOT_A_CANDIDATE. A 503 SERVICE_UNAVAILABLE (retryable) means the reference data could not be read. Any unexpected failure returns 500 INTERNAL_ERROR with meta.correlation_id. An oversized body returns 413 PAYLOAD_TOO_LARGE and an unsupported charset 415 UNSUPPORTED_MEDIA_TYPE, both in the same envelope. One Idempotency-Key names one order of this shop; repeating it with the same body returns that order, with another body IDEMPOTENCY_CONFLICT. Since FEAT-SRC-03 Slice A2 the body must carry prohibited_goods_acknowledged true; the acknowledging user and time are stored on the order and in its audit entry.
     */
    post: operations['createOrder'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/orders/validate': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Check a source order body without saving it (FEAT-SRC-03)
     * @description Requires order:view_create, as createOrder does, and no order or audit data is written. Reports required and invalid values, the prohibited-goods acknowledgement and a source_order_code already used in the shop as blocking issues, and missing parcel dimensions as a warning. A caller who also holds order:view and pii:unmask is warned with POSSIBLE_DUPLICATE when an order inside their read scope with the same recipient phone and COD was created in the last 24 hours. An issue names the field and a code, never the submitted value. Permission, scope, sender origin and the duplicate lookup are read from one consistent snapshot. A sender warehouse or branch outside the caller's write scope returns 403 SCOPE_FORBIDDEN as createOrder does; the duplicate lookup runs only for an origin the caller may write to. Malformed JSON returns 400, an oversized body 413 and an unsupported charset 415, all in the canonical envelope.
     */
    post: operations['validateOrder'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/orders/ingestions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the shop's stored ingestion batches, newest first (FEAT-SRC-02 B3)
     * @description Requires order:view. A reader whose scope covers the whole shop (the system Owner, a tenant-wide reader, or wildcard warehouse and branch grants) lists every batch; any other reader lists only the batches they sent. Every batch ingestOrders processed is stored with its counts; a request refused whole (400, 409 INGESTION_CONFLICT) stores nothing. Ordered by ingested_at, then id; page numbers are offsets into the current result. Unknown, repeated or malformed parameters return 400 VALIDATION_ERROR without echoing values. Sent with Cache-Control private, no-store and no ETag.
     */
    get: operations['listOrderIngestions'];
    put?: never;
    /**
     * Ingest a batch of OMS/POS orders with lineage (FEAT-SRC-02)
     * @description Requires order:view_create; each row needs a warehouse (and optional branch) grant over its sender warehouse, as for createOrder. Each row is idempotent per shop, source system and external_order_id: the same payload returns the order it created (REPLAYED), another payload is rejected with IDEMPOTENCY_CONFLICT (409). Rows succeed or fail on their own and the response lists every row's outcome; a malformed envelope rejects the request with 400. Permission, scope and every row are decided in one snapshot. 409 INGESTION_CONFLICT (retryable) means a concurrent batch kept colliding; resend the batch. An oversized body returns 413 and an unsupported charset 415, both in the canonical envelope; any unexpected failure returns 500 INTERNAL_ERROR.
     */
    post: operations['ingestOrders'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/orders/ingestions/files': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Ingest the order rows of a stored source file with file, revision and row lineage (FEAT-SRC-02 A3)
     * @description Same permission, scope, per-row outcomes, snapshot and idempotency as ingestOrders (the key is shop, source system and external_order_id whatever the channel). raw_import_id must name a SOURCE_ORDER raw import of the shop, else 404 RAW_IMPORT_NOT_FOUND after the permission checks and nothing is stored. Each created order's lineage records the file, its SHA-256 (the revision) and source_row. A source_row repeated in the batch is a row VALIDATION_ERROR; one already linked to another external id is REJECTED SOURCE_ROW_CONFLICT (409).
     */
    post: operations['ingestOrderFile'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/orders/ingestions/{batch_id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read one stored ingestion batch with every row's outcome (FEAT-SRC-02 B3)
     * @description Requires order:view and the same reader rule as listOrderIngestions. Rows are in row order with the outcome, the order id of a CREATED or REPLAYED row, and the status, code and field codes of a REJECTED row; server messages are not stored. A batch of another shop, outside the reader rule or missing returns the same 404 RESOURCE_NOT_FOUND. Order ids are references: opening one goes through getOrder and its scope. Sent with Cache-Control private, no-store and no ETag.
     */
    get: operations['getOrderIngestion'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/orders/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read one source order of the authenticated shop within the reader's scope
     * @description Requires order:view. Phone and address line are masked unless the reader holds pii:unmask. Foreign, missing and out-of-scope orders return the same 404.
     */
    get: operations['getOrder'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Edit a manual source order before shipment (FEAT-SRC-01 A3)
     * @description Requires order:view_create and write scope over both the order's current and its new sender warehouse and branch. The body replaces the order: every createOrder field, read by the same rules (all field errors in one 400, nothing changed), plus `version`, the version the edit started from. When another edit was saved since, the request returns 409 VERSION_CONFLICT with current_version and nothing changes; a saved edit returns the order at the next version. prohibited_goods_acknowledged must be true again and is stored with the editor and time; the address is matched again as on create. A taken source_order_code is 409 DUPLICATE_ORDER_CODE. Orders ingested from an OMS, and orders with a shipment or a shipment draft that is not CREATE_FAILED or DISCARDED, are 409 ORDER_NOT_EDITABLE. Foreign, missing, malformed and out-of-scope ids return the same 404; an order the editor can read but not write is 403 SCOPE_FORBIDDEN. One audit entry holds the order facts before and after and the names of the changed fields, never recipient values. No Idempotency-Key: a repeated edit that was already saved returns VERSION_CONFLICT, and the client reloads the order. An oversized body returns 413 PAYLOAD_TOO_LARGE and an unsupported charset 415 UNSUPPORTED_MEDIA_TYPE, in the same envelope. Errors are sent with Cache-Control private, no-store.
     */
    patch: operations['updateOrder'];
    trace?: never;
  };
  '/orders/{id}/shipping-options': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['getShippingOptions'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/orders/{id}/routing-decision': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['selectShippingOption'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipping-options/live-quotes': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-QTE-01. Asks every ACTIVE connected carrier account in the caller's live account scope for a quote at once, each with its own timeout, so one slow carrier never delays the others' answers. A timeout or provider failure is UNKNOWN_ERROR, never UNSUPPORTED (BR-AVL-02). A read: no Idempotency-Key and nothing is persisted (snapshots belong to FEAT-QTE-03). Accounts outside the caller's tenant or scope, including any named in account_ids, are silently absent. The body must be uncompressed application/json of at most 16 KiB: a malformed, empty, non-JSON or compressed body is 400 VALIDATION_ERROR and an oversized one 413 PAYLOAD_TOO_LARGE, both checked before authentication. Errors raised before the controller runs (body reader, session and permission guards) keep their own status and code regardless of elapsed time; QUOTE_BUDGET_EXHAUSTED is only produced by the quote handler. The quote budget (default 8 s) is measured from request receipt, before the body is read, and bounds the eligibility transaction and the carrier fan-out; body reading and the guards count against it but cannot be interrupted. When the guards allow the request, the handler validates the body first (400 VALIDATION_ERROR whatever the time left); if the budget is then spent (nothing left), it answers 503 QUOTE_BUDGET_EXHAUSTED with no carrier call. A non-4xx failure of the eligibility transaction is the same 503 once that transaction's own timeout or the receipt deadline has passed, or when it stems from an expired transaction; any earlier failure is 503 SERVICE_UNAVAILABLE. A budget that runs out after the transaction marks each unanswered account UNKNOWN_ERROR TIMEOUT. FEAT-QTE-02 Slice A2: when a carrier adapter returns D2 fee breakdown data, each option carries a normalized view (components in catalog order, stated VAT state, SLA, pickup window, received_at, expiry with source and quote state derived at answer receipt); legacy partial options without D2 data preserve the QTE-01/SEL-01 wire fields without inventing missing breakdown values. */
    post: operations['getLiveQuotes'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/scans': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Record the receipt of a returned parcel by scanning its waybill (FEAT-RET-02)
     * @description Requires shipment:receive_return and a warehouse (and branch) grant over the shipment; tenant-wide search does not grant a receipt, and a shipment naming neither warehouse nor branch needs every grant. The waybill must belong to a shipment of the session shop whose canonical status is RETURNING or RETURNED. One parcel has at most one receipt: a later scan returns 409 RETURN_ALREADY_RECEIVED with the receipt_id. The Idempotency-Key is the offline queue's scan id: the same key and waybill return the same receipt (201), the key with another waybill returns 409 IDEMPOTENCY_CONFLICT. An offline scan may send device_scanned_at, the device's own scan time with an offset, within 30 days before and 5 minutes after the server time; it is stored beside the server received_at and joins the request hash, so the key with another device time is also 409 IDEMPOTENCY_CONFLICT. Foreign, unknown and unreadable waybills return the same 404. A malformed or duplicate-key JSON body is 400, a body over 4 KiB 413 and a body that is not uncompressed UTF-8 JSON 415. Unexpected failures return 503 SERVICE_UNAVAILABLE (retryable). Responses are not cacheable.
     */
    post: operations['scanReturn'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/scans/{receipt_id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read one return scan receipt (FEAT-RET-02)
     * @description Requires shipment:receive_return. The receipt must be a scanned return record of the session shop whose shipment the caller can read (tenant-wide search may read); foreign, unknown, unscanned, out-of-scope or malformed ids return the same 404. Nothing is written. Unexpected failures return 503 SERVICE_UNAVAILABLE (retryable). Responses are not cacheable.
     */
    get: operations['getReturnScanReceipt'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/scans/{receipt_id}/condition': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read a scanned return's condition checklist with its corrections (FEAT-RET-03 A2)
     * @description Requires shipment:receive_return. The receipt must be a scanned return record of the session shop that the caller can see (tenant-wide search may read); foreign, unknown, unscanned or malformed ids return the same 404 RESOURCE_NOT_FOUND. A receipt without a checklist returns 404 CONDITION_NOT_RECORDED. Returns the current answers, the revision and every correction, oldest first. Responses are not cacheable.
     */
    get: operations['getReturnCondition'];
    put?: never;
    /**
     * Record the condition checklist of a scanned return (FEAT-RET-03)
     * @description Requires shipment:receive_return and a warehouse (and branch) grant over the receipt's shipment; tenant-wide search does not grant it. The receipt must be a scanned return record of the session shop; foreign, unknown, unscanned or malformed ids return the same 404. A receipt has one checklist: a later one returns 409 CONDITION_ALREADY_RECORDED with the check_id. The same Idempotency-Key and answers return the same checklist (201); the key with other answers or another receipt returns 409 IDEMPOTENCY_CONFLICT. The expected quantity is the order's item count when the order shipped as one parcel, otherwise null (result UNVERIFIED). An empty parcel must count 0 and a count of 0 must be EMPTY. A malformed or duplicate-key JSON body or a number with a fraction or exponent is 400, a body over 4 KiB 413 and a body that is not uncompressed UTF-8 JSON 415. Unexpected failures return 503 SERVICE_UNAVAILABLE (retryable). Responses are not cacheable.
     */
    post: operations['recordReturnCondition'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/scans/{receipt_id}/condition/corrections': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Correct a return's condition checklist as a second person (FEAT-RET-03 A2)
     * @description Requires shipment:receive_return and a warehouse (and branch) grant over the receipt's shipment; tenant-wide search does not grant it (403 SCOPE_FORBIDDEN). The user who last wrote the checklist (its checker or last corrector) gets 403 SECOND_PERSON_REQUIRED. revision must be the checklist's current revision, otherwise 409 CONDITION_REVISION_STALE with check_id. The answers follow recordReturnCondition; answers equal to the current ones are 400 NO_CHANGE. The expected quantity stays the one stored at checking and the outcome is re-derived. Each correction keeps the replaced answers in the checklist's history. The same Idempotency-Key and body return 200 with the current checklist; the key with another body or receipt returns 409 IDEMPOTENCY_CONFLICT. Foreign, unknown, unscanned or malformed ids return 404 RESOURCE_NOT_FOUND, a receipt without a checklist 404 CONDITION_NOT_RECORDED. Body errors and 413/415/503 follow recordReturnCondition. Responses are not cacheable.
     */
    post: operations['correctReturnCondition'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipping-options/comparison': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-SEL-01. Runs the getLiveQuotes read (same body, body reader, guards, permission shipment:quote_carrier, account scope, budget and errors) and compares every AVAILABLE option that has not expired when the last carrier answered. CHEAPEST is the lowest total payable fee (BR-SEL-01); FASTEST the lowest guaranteed sla_days.max_days, then min_days; BALANCED the highest balanced_score, an integer 0..100 weighing price and speed equally across the options that state an SLA. Ties: CHEAPEST falls to the lower sla_days.max_days (an option without an SLA last), then input order; FASTEST to the lower fee, then input order; BALANCED to the lower fee, then the lower sla_days.max_days, then input order. Input order is account creation, then carrier answer order. min_days breaks ties for FASTEST only. An option without an SLA can be CHEAPEST but never FASTEST or BALANCED. Historical carrier performance is not yet connected, so history is unavailable and never changes a badge. A read: nothing is chosen, routed or stored. */
    post: operations['compareQuotes'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/orders/{id}/quote-snapshots': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Choose a live carrier price for an order and keep it as immutable evidence (FEAT-QTE-03 Slice A2)
     * @description Requires shipment:quote_carrier and order:view_create, the order inside the caller's branch and warehouse grants (tenant-wide search does not grant this write) and the account an ACTIVE connected account of the shop inside the caller's carrier-account scope. The server asks the carrier itself for that one account and service and stores the exact request and response bodies with SHA-256 digests, the normalized price and who chose it when; no price is taken from the body. The Idempotency-Key is the capture key: a stored snapshot under it replays with 200 when its order, account and service match, otherwise 409 IDEMPOTENCY_CONFLICT; a new snapshot is 201. A foreign, missing or out-of-scope order or account is 404 RESOURCE_NOT_FOUND naming id or carrier_account_id, and no carrier is asked. No adapter or no answer within 6 s is 503 CARRIER_UNAVAILABLE (retryable); a carrier that does not serve the request is 422 QUOTE_UNAVAILABLE; an adapter answer that fails the evidence checks is 502 CARRIER_RESPONSE_INVALID naming the field path only; an expired price is 409 QUOTE_EXPIRED (retryable). Request and response bodies are returned only to a caller holding pii:unmask, otherwise null. A malformed, duplicate-key, non-JSON or compressed body is 400 and one over 8 KiB is 413, both in the canonical envelope.
     */
    post: operations['captureQuoteSnapshot'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/quote-snapshots/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read one chosen-quote snapshot with its integrity check (FEAT-QTE-03 Slice A2)
     * @description Requires order:view and the snapshot's order inside the caller's read scope. Both stored bodies are re-hashed on every read and integrity is VERIFIED or MISMATCH. Bodies are returned only to a caller holding pii:unmask, otherwise null; digests are always returned. A foreign, missing, malformed or out-of-scope id is the same 404.
     */
    get: operations['getQuoteSnapshot'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipping-options/routing-decision': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-SEL-03. Runs the compareQuotes read (same reader, guards, permission shipment:quote_carrier, account scope, budget and errors) and applies the routing policy to the options it judged bookable: only AVAILABLE options that have not expired when the last carrier answered (BR-AVL-03). CHEAPEST, FASTEST and BALANCED select the option holding that comparison badge and rank the rest with the same tie-breaks as the fallback chain; options without an SLA come last under FASTEST and BALANCED. When options are eligible but none holds the requested badge (only options without an SLA under FASTEST or BALANCED), the first option of that order is selected with source FALLBACK and reason_code NO_BADGE_HOLDER, never POLICY. An override naming one of those options (account and exact service code) is selected instead; any other override is REJECTED with OPTION_NOT_ELIGIBLE and the policy choice stands. With nothing eligible, selected is null and reason_code NO_ELIGIBLE_OPTION. A read: no shipment is booked and nothing is stored. Slice A2: without strategy the shop's routing policy (getRoutingPolicy) decides when it is enabled, else 409 AUTO_ROUTING_DISABLED naming strategy with no carrier called; the BALANCED badge is scored with the shop's recommendation weights (cost and speed, renormalised; reliability is not applied without a performance source). Policy and weights are read in the eligibility snapshot and echoed in decision.policy and decision.weights. */
    post: operations['decideRoute'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the shipment drafts of one source order, newest first (FEAT-SHP-01 Slice A2b)
     * @description Requires shipment:create_update and read scope over the source order. Returns every draft of the order in any status (including DISCARDED and CREATE_FAILED), each at its current version. Permission is checked before the query parameters; every invalid parameter is reported in one 400. A foreign, missing or out-of-scope order returns 404. A request body is drained unread; one over 16 KiB is 413, and a body stream that fails while being drained is 400. Responses are private, no-store and carry no ETag.
     */
    get: operations['listShipmentDraftsForOrder'];
    put?: never;
    /**
     * Create the shipment draft of a source order (FEAT-SHP-01)
     * @description Requires shipment:create_update and a warehouse (and branch) grant over the order's sender warehouse; tenant-wide search does not grant a write. Content is copied from the order and any field in the body overrides it. One Idempotency-Key names one draft of this shop; repeating it with the same body returns that draft, with another body IDEMPOTENCY_CONFLICT. An order has at most one open draft. Unexpected failures return 503 SERVICE_UNAVAILABLE. Responses are not cacheable.
     */
    post: operations['createShipmentDraft'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/bulk-create': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Send the carrier create command for several shipment drafts with one outcome per row (FEAT-SHP-03)
     * @description Requires shipment:create_update. Each row is the FEAT-SHP-02 create command for one draft (createShipmentFromDraft): the same write scope, account use, version and capability checks, claim before the carrier call and reconcile before any retry. A malformed row or a draft listed twice is a 400 and nothing is sent. Otherwise the answer is a 200 with one entry per row in request order, never a single success or failure for the batch: COMMAND with the command's state, REJECTED with the refusal (nothing was sent for that row) or NOT_CONFIRMED when the server could not confirm the row. One Idempotency-Key names one batch of this shop: repeating it with the same rows replays each row's command (reconciling unknown outcomes) and re-checks rows that have no command; other rows are IDEMPOTENCY_CONFLICT. Responses are not cacheable.
     */
    post: operations['bulkCreateShipmentsFromDrafts'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/bulk-create-jobs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Send up to 100 shipment drafts to the carrier as a background job (FEAT-SHP-03 A2)
     * @description Requires shipment:create_update. The body and its checks are bulkCreateShipmentsFromDrafts' with up to 100 rows; a malformed row or a draft listed twice is a 400 and nothing runs. Otherwise the answer is a 202 with the job; its rows then run in the background, each as the FEAT-SHP-02 create command under its own key, and each answered row is stored with the same per-row outcome as the synchronous route. One Idempotency-Key names one job of this shop and user: repeating it with the same rows returns the job and, when the job stalled or finished with NOT_CONFIRMED rows, runs again only the rows without a confirmed answer (a replay of their commands, never a second booking). Other rows or another user are IDEMPOTENCY_CONFLICT. Responses are not cacheable.
     */
    post: operations['startShipmentBulkCreateJob'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/bulk-create-jobs/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read a bulk create job's progress and stored per-row report (FEAT-SHP-03 A2)
     * @description Requires shipment:create_update. Only the user who started the job, in the same shop, can read it; any other id is 404. STALLED means the job has not moved for 120 seconds: repeat the start request with the same key and rows to resume it. Responses are not cacheable.
     */
    get: operations['getShipmentBulkCreateJob'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read one shipment draft at its current version
     * @description Requires shipment:create_update and read scope over the source order. Foreign, missing and out-of-scope drafts return the same 404. A request body is drained unread; one over 16 KiB is 413, and a body stream that fails while being drained is 400.
     */
    get: operations['getShipmentDraft'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Save a new version of a shipment draft
     * @description Requires shipment:create_update and write scope over the source order. `version` is the version the edit started from; when another save came first the request returns 409 VERSION_CONFLICT and nothing changes. Each save keeps earlier versions unchanged.
     */
    patch: operations['updateShipmentDraft'];
    trace?: never;
  };
  '/pickup-requests': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List one pickup date's pickup requests (FEAT-PUP-01 A2)
     * @description Requires shipment:print_handover. Returns the shop's requests for one pickup date in window start and id order, optionally narrowed by warehouse and status, only those whose pickup warehouse and carrier account are in the actor's read scope (tenant-wide search widens; an empty scope returns an empty list). Every parameter may appear at most once; unknown, repeated or malformed parameters are one 400 listing every field, and an unknown parameter is reported as query without its name. The request takes no body (400). Responses are not cacheable.
     */
    get: operations['listPickupRequests'];
    put?: never;
    /**
     * Request a pickup for a batch of shipments (FEAT-PUP-01)
     * @description Requires shipment:print_handover, a warehouse (and branch) grant and a carrier-account grant over every shipment; tenant-wide search does not grant a write. A replay is refused unless the stored request's warehouse and carrier account are in scope too. One 400 lists every invalid field; an unknown property is reported against body without its name. All shipments share one carrier account and one pickup warehouse, await pickup and are in no open pickup request. The date lies between today and today + 6 in Vietnam and the shift has not ended. One Idempotency-Key names one request of this shop; repeating it with the same shipments, date and shift returns that request, with another body IDEMPOTENCY_CONFLICT. A1 records the request as REQUESTED; nothing is sent to the carrier yet. Unexpected failures return 500 INTERNAL_ERROR (retryable). Responses are not cacheable.
     */
    post: operations['createPickupRequest'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/pickup-requests/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read one pickup request with its shipments, window and status
     * @description Requires shipment:print_handover and read scope over the pickup warehouse and its carrier account (tenant-wide search widens reads). Foreign, missing, malformed and out-of-scope ids return the same 404. A request body is refused with 400.
     */
    get: operations['getPickupRequest'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/pickup-requests/{id}/cancel': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Cancel a pickup request before the courier comes and release its shipments (FEAT-PUP-01 A2)
     * @description Requires shipment:print_handover, read scope over the request's warehouse and carrier account (else 404) and a warehouse (and branch) grant and carrier-account grant over them (else 403); tenant-wide search does not grant a write. A REQUESTED request becomes CANCELLED and every shipment in it is released, so it can be booked again. Cancelling a CANCELLED request returns it unchanged. A HANDED_OVER request is refused. The request takes no body and no Idempotency-Key (400 for a body). Responses are not cacheable.
     */
    post: operations['cancelPickupRequest'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/pickup-requests/{id}/handover': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read the handover of a pickup request, expected against handed-over parcels
     * @description Requires shipment:print_handover and read scope over the request's warehouse and carrier account (tenant-wide search widens reads). Foreign, missing, malformed and out-of-scope ids, and a request without a handover, return the same 404. A request body is refused with 400.
     */
    get: operations['getPickupHandover'];
    put?: never;
    /**
     * Record the parcels handed to the courier for a pickup request (FEAT-PUP-02)
     * @description Requires shipment:print_handover, read scope over the request's warehouse and carrier account (else 404) and a warehouse (and branch) grant and carrier-account grant over them (else 403); tenant-wide search does not grant a write. The body lists the shipments the courier took (0 to 100, no repeats); every one must be an open shipment of this request. Each expected shipment is stored as HANDED_OVER or MISSING, and missing shipments leave the request so they can be booked again. A request has one handover, recorded from 00:00 of its pickup date in Vietnam. One Idempotency-Key names one handover of this shop; repeating it with the same request and shipments returns that handover, with another body IDEMPOTENCY_CONFLICT. One 400 lists every invalid field; an unknown property is reported against body without its name. Unexpected failures return 500 INTERNAL_ERROR (retryable). Responses are not cacheable.
     */
    post: operations['recordPickupHandover'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/{id}/waybill-link': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Link a waybill made in the carrier portal or by hand to a shipment draft (FEAT-SHP-04)
     * @description Requires shipment:create_update, write scope over the source order and use of the carrier account (in the user's carrier account grants, bound to no warehouse or to the sender warehouse); the account's connection status is not checked because no carrier call is made. `version` must be the draft's current version. The draft moves to CREATED, a shipment is recorded with the waybill (stored upper-case) and the parcel of that version, and an audit entry names the actor, account, waybill and source. Repeating the same link returns it with 200; another link of a linked draft is SHIPMENT_ALREADY_LINKED. Foreign, missing, out-of-scope and malformed ids return the same 404. A body with a repeated key or a non-integer number literal is 400. Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['linkShipmentWaybill'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/{id}/versions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the saved versions of a shipment draft, newest first (FEAT-SHP-01 Slice A2a)
     * @description Requires shipment:create_update and read scope over the source order, as getShipmentDraft. Each saved version is returned once with its full content, author and time; versions are never changed after they are saved. Permission is checked before the paging parameters; foreign, missing, malformed and out-of-scope drafts return the same 404. A request body is drained unread; one over 16 KiB is 413, and a body stream that fails while being drained is 400. Responses are private, no-store and carry no ETag.
     */
    get: operations['listShipmentDraftVersions'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/{id}/discard': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Discard a shipment draft (FEAT-SHP-01 Slice A2b)
     * @description Requires shipment:create_update and write scope over the source order. Moves a DRAFT to DISCARDED: it can no longer be edited or sent to the carrier, its versions are kept, and the order is free for a new draft. `version` is the version the operator saw; when another save came first the request returns 409 VERSION_CONFLICT with current_version. Discarding a draft that is already DISCARDED returns it again (200), so a retry needs no Idempotency-Key. A draft sent to the carrier returns 409 SHIPMENT_NOT_EDITABLE. Foreign, missing, malformed and out-of-scope drafts return the same 404; read-only scope is 403 SCOPE_FORBIDDEN.
     */
    post: operations['discardShipmentDraft'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/{id}/create': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Send the carrier create command for a shipment draft (FEAT-SHP-02)
     * @description Requires shipment:create_update, write scope over the source order and use of the carrier account (the Owner, or the account in the user's carrier account grants; an account bound to a warehouse ships only from it). `version` must be the draft's current version. One Idempotency-Key names one command of this shop: the same key and body return the command's current state, another body IDEMPOTENCY_CONFLICT. Repeating the request for a command whose outcome is unknown first looks the order up at the carrier by client_reference; create is sent again only after a verified not-found once the reconciliation window has passed, never blindly. Every recorded command state, unknown included, is a 200 with the state in the body. A body with a repeated key or a non-integer number literal is 400. Responses are not cacheable.
     */
    post: operations['createShipmentFromDraft'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/{id}/create/reconcile': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Settle a create command that waits for manual reconciliation (FEAT-SHP-02 A2)
     * @description Requires shipment:create_update and write scope over the source order; foreign, missing, out-of-scope and malformed draft ids return the same 404. Only a command whose outcome is unknown and that waits for a person (next_action MANUAL_RECONCILIATION) can be settled, at the attempt the caller saw. outcome CREATED records the carrier's waybill_code and writes the shipment (shipment_id); NOT_CREATED records CREATE_FAILED with failure_code CONFIRMED_NOT_CREATED and frees the order for a new draft. Repeating a settle that already produced the same result returns 200 with the command. The settle is audited with the acting user. A body with a repeated key or a non-integer number literal is 400. Responses are not cacheable.
     */
    post: operations['settleShipmentCreate'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/{id}/update': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Send a carrier update for a created shipment (FEAT-SHP-05)
     * @description Updates the content of a shipment the carrier created (status CREATED), addressed by its draft id. Requires shipment:create_update, write scope over the source order and use of the shipment's carrier account (the Owner, or the account in the user's carrier account grants). `version` must be the shipment's current content version. The carrier account needs a wired update adapter and UPDATE capability evidence, and UPDATE_COD as well when cod_vnd changes; otherwise 422 with nothing written. A change to weight, dimensions, COD, declared value or fee payer is price-affecting: without `confirm_requote: true` it is 409 REQUOTE_REQUIRED and nothing is sent; with it, the update result carries the carrier's recomputed fee or marks the shipment REQUOTE_REQUIRED, never keeping the old fee silently. One Idempotency-Key names one update of this shop: the same key and body return its stored state without calling the carrier, another body IDEMPOTENCY_CONFLICT. A timed-out update is UPDATE_OUTCOME_UNKNOWN and blocks further updates until it is reconciled. Responses are not cacheable.
     */
    post: operations['updateCreatedShipment'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipment-drafts/{id}/recovery': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Explain why a shipment draft has no carrier option yet and list the recovery actions
     * @description FEAT-AVL-02 A1, read-only. Requires shipment:create_update and read scope over the source order; the session, permission and grants are re-read in one snapshot. Foreign, missing, out-of-scope and malformed ids return the same 404. input_issues names the inputs every serviceability check needs that the draft lacks (sender warehouse, recipient province, district, ward), never their values. accounts lists the carrier accounts the user may use that are bound to no warehouse or to the sender warehouse, oldest first, at most 100: an outage is UNKNOWN_ERROR and never unsupported, an account to repair is ACCOUNT_ACTION_REQUIRED, and a carrier whose serviceability or create API is not verified is MANUAL_ONLY. no_option is true when an input is missing or no account is CHECKABLE; then KEEP_DRAFT and MANUAL_CARRIER are always offered. A2: when the input is complete and the caller also holds shipment:quote_carrier, the first 20 CHECKABLE accounts are asked through the FEAT-AVL-01 check; an account becomes UNSUPPORTED or INPUT_REQUIRED, with the carrier's reason and EDIT_INPUT, only when every service of it says so. A timeout, carrier error or missing adapter leaves it CHECKABLE and is never reported as unsupported. Responses are Cache-Control private, no-store and carry no ETag. A request body is drained unread; one over 16 KiB is 413.
     */
    get: operations['getShipmentDraftRecovery'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['createShipment'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['getShipment'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/cancel': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Cancel one shipment after explicit confirmation (FEAT-SHP-06 A1)
     * @description Requires shipment:cancel_redeliver and the order write rule over the shipment's branch and warehouse (tenant-wide search never grants it); a shipment the caller may read but not write is 403 SCOPE_FORBIDDEN. Foreign, missing, out-of-scope and malformed ids return the same 404. Only a DRAFT or PICKING shipment (before pickup) can be cancelled: CANCELLED is 409 SHIPMENT_ALREADY_CANCELLED, any other status 409 SHIPMENT_NOT_CANCELLABLE. The shipment's carrier account must hold permission profile ACTION (FEAT-CAR-03); an OBSERVE, legacy or missing account is 409 CARRIER_ACTION_NOT_PERMITTED (next_action GRANT_CARRIER_ACTION) with nothing recorded under the key, nothing sent and one CARRIER_ACTION_DENIED audit row. The carrier CANCEL capability decides before any call; when it is not confirmed for the account, or no carrier adapter is wired, the request is recorded MANUAL_REQUIRED and the shipment is left unchanged. Only a carrier-confirmed cancel moves the shipment to CANCELLED. A carrier call still running after 20 s is answered PENDING and is never sent again while it runs (the same key is 409 CANCEL_IN_PROGRESS); its outcome is recorded when it settles. A call aborted at 30 s records OUTCOME_UNKNOWN; repeating the same key reads the carrier's state and never sends the cancel again: cancelled there records CANCELLED, anything else stays OUTCOME_UNKNOWN (retry the same key, or cancel on the carrier portal and retry to record it). One Idempotency-Key names one cancel request of this shop: the same key and body return the recorded request, another body is 409 IDEMPOTENCY_CONFLICT. A shipment has at most one request in flight (409 CANCEL_IN_PROGRESS). The body is read strictly (duplicate keys, malformed JSON and non-JSON are 400; over 4 KiB is 413). Responses are Cache-Control private, no-store and carry no ETag. Source sync is a later slice.
     */
    post: operations['cancelShipment'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/label': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read one shipment's label (carrier label, else the approved normalized one)
     * @description FEAT-LBL-01 A1 and A2, read-only. Requires shipment:print_handover; the session, permission and branch/warehouse grants are re-read in one snapshot. Visibility follows the getTracking rule; foreign, missing, out-of-scope and malformed ids return the same 404. The status is the getTracking current_status (the latest event's canonical status, else the stored one). A DRAFT shipment (no waybill yet) or a CANCELLED one (BR-LBL-01), by that status or by the stored one, returns 409 LABEL_NOT_AVAILABLE with field status (NOT_CREATED or CANCELLED) before any recipient data is read; so does a shipment whose current waybill was voided (FEAT-LBL-03 A2: CARRIER_SWITCHED for a switched-away waybill, CANCELLED for any other void); a shipment whose warehouse resolves to no row of the shop returns 409 LABEL_NOT_AVAILABLE with field warehouse_id (MISSING_SENDER). The label is rendered by Ship Dễ from stored data (source SHIPDE_NORMALIZED); the sender is the shipment's pickup warehouse; the barcode encodes the tracking code in CODE128; the recipient address is complete and the recipient phone is masked unless the reader holds pii:unmask. cod_amount is integer VND; a stored amount that is not a safe integer returns a non-retryable 500. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR. A2: after every check above has passed, and only when a label adapter is wired for the carrier, the shipment's carrier account has an environment and its LABEL capability is allowed, the carrier is asked for its own label (CARRIER-ADAPTER getLabel) for at most 8 seconds. A well-formed PDF, ZPL or PNG label of the same tracking code (at most 1 MiB) is returned with source CARRIER and carrier_document; anything else (no adapter, refusal, error, timeout, unusable answer) returns the normalized label unchanged. No adapter is wired yet.
     */
    get: operations['getShipmentLabel'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/labels/print': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Print or reprint the labels of one or many shipments
     * @description FEAT-LBL-02 A1. Requires shipment:print_handover; the actor is locked and the session, permission and branch/warehouse grants are re-read in one snapshot. Takes 1 to 50 distinct shipment ids; each label is built exactly as getShipmentLabel builds it, in request order, and the first shipment that cannot be printed decides the whole request (nothing is recorded): foreign, missing and out-of-scope ids return 404 RESOURCE_NOT_FOUND with field shipment_ids[i] and one LABEL_PRINT_DENIED audit row; a DRAFT or CANCELLED shipment, one whose current waybill was voided (FEAT-LBL-03 A2, code CARRIER_SWITCHED or CANCELLED) or one without a sender warehouse returns 409 LABEL_NOT_AVAILABLE with field shipment_ids[i].status or shipment_ids[i].warehouse_id. Otherwise every label is recorded with the next print number of its shipment (1 is the first print; reprint is true after that) and one LABEL_PRINTED or LABEL_REPRINTED audit row. The paper size is the requested one, else the sender warehouse's printer default, else A6; dpi and printer_name come from the warehouse. If a concurrent print keeps taking the same number, 409 PRINT_IN_PROGRESS (retryable). A malformed, duplicate-key, non-JSON or compressed body returns 400 and one over 8 KiB returns 413. Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['printShipmentLabels'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/redelivery': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['requestRedelivery'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/carrier-switch': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Tell whether a shipment may still switch carrier and to which accounts
     * @description FEAT-SHP-07 A1, read-only; the switch command is A2. Requires shipment:create_update and read scope over the shipment's branch and warehouse; the session, permission and grants are re-read in one snapshot. Foreign, missing, out-of-scope and malformed ids return the same 404. status is the canonical status /tracking reports (latest event by occurred_at, else the stored status). stage is CLOSED when the stored or tracked status is DELIVERED, RETURNED, CANCELLED, LOST or DAMAGED, BEFORE_PICKUP when both are DRAFT or PICKING, else AFTER_PICKUP. A switch is allowed only before pickup: no approved exception flow exists, so AFTER_PICKUP is never switchable. blocked_reason follows that precedence, then SCOPE_READ_ONLY without write scope, then NO_USABLE_ACCOUNT. accounts is filled only before pickup with write scope: the shop's other accounts bound to no warehouse or to the sender warehouse and granted to the user, oldest first, at most 100, each with the create gate outcome. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR.
     */
    get: operations['getShipmentCarrierSwitch'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/exceptions/{id}/redelivery': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Request a confirmed redelivery of a delivery exception, or open its manual checklist
     * @description FEAT-EXC-04 A1. Requires shipment:cancel_redeliver; the actor row, session and permissions are locked and re-read in one repeatable-read snapshot. A case the caller cannot read (Owner, search:tenant_wide, or every branch or warehouse it names granted) is 404, like foreign, missing and malformed ids; changing it needs branch and warehouse grants (a case naming no place needs every branch and warehouse) or it is 403 SCOPE_FORBIDDEN. The body confirms the command (`confirmed: true`) for the case `version` the caller saw. Idempotency-Key is scoped to the case: the same key and body replay the stored request with 200 and `replayed: true`; the same key with another body is 409 IDEMPOTENCY_CONFLICT. Only a DELIVERY_FAIL case whose shipment is IN_TRANSIT or OUT_FOR_DELIVERY qualifies (else 409 REDELIVERY_NOT_APPLICABLE); RESCUED, RETURNING, RETURNED and UNRESOLVED cases are 409 CASE_CLOSED; an open request or a case already in REATTEMPT_REQUESTED or WAITING_REATTEMPT is 409 REDELIVERY_ALREADY_OPEN (with request_id when a request is open); a different version is 409 VERSION_CONFLICT with current_version. When the shipment's carrier account has the REDELIVERY capability verified, the request is a CARRIER_COMMAND recorded as PENDING_DISPATCH and the case becomes REATTEMPT_REQUESTED (version + 1); a case already at version 2147483647 cannot take that increment and is 409 CASE_VERSION_EXHAUSTED (not retryable, nothing written); this slice sends nothing to the carrier. Otherwise it is a MANUAL_CHECKLIST (CHECKLIST_OPEN) naming the capability refusal, the case is unchanged and the checklist steps are returned. Each new request writes one audit row. The body must be JSON without repeated keys and with integer numbers only. Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['requestExceptionRedelivery'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/exceptions/{id}/redelivery/{request_id}/checklist': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Tick one step of a redelivery request's manual checklist
     * @description FEAT-EXC-04 A2 (D11). Same permission, snapshot and case scope as requestExceptionRedelivery. The body names the request `version` the caller saw and one `step`; `carrier_reference` (1..64 characters after trimming, no control characters) is required for RECORD_CARRIER_REFERENCE and not allowed for any other step. Steps may be ticked in any order. A CARRIER_COMMAND request has no checklist (409 CHECKLIST_NOT_APPLICABLE). A step already done answers 200 with `replayed: true` and writes nothing when the reference is the stored one, else 409 STEP_ALREADY_DONE. A closed checklist is 409 CHECKLIST_CLOSED and a different version is 409 VERSION_CONFLICT with current_version. A tick records the step and the reference, takes request version + 1 and writes one audit row without the reference text. No Idempotency-Key: the state and the version make a retry safe. Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['tickExceptionRedeliveryChecklistStep'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/exceptions/{id}/redelivery/{request_id}/close': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Close a complete manual redelivery checklist; the case awaits the reattempt
     * @description FEAT-EXC-04 A2 (D12). Same permission, snapshot and case scope as requestExceptionRedelivery. The body confirms (`confirmed: true`) the request `version` the caller saw. A request already CHECKLIST_DONE answers 200 with `replayed: true` and writes nothing. Then, in order: a CARRIER_COMMAND request is 409 CHECKLIST_NOT_APPLICABLE; a different version is 409 VERSION_CONFLICT with current_version; a step not done is 409 CHECKLIST_INCOMPLETE with missing_steps; a RESCUED, RETURNING, RETURNED or UNRESOLVED case is 409 CASE_CLOSED. Closing sets CHECKLIST_DONE and closed_at and takes request version + 1; the case becomes REATTEMPT_REQUESTED with version + 1 (left unchanged when already REATTEMPT_REQUESTED or WAITING_REATTEMPT; a case at version 2147483647 is 409 CASE_VERSION_EXHAUSTED before any write). One audit row per close. Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['closeExceptionRedeliveryChecklist'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/tracking': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read one shipment's event timeline, derived current state and freshness
     * @description FEAT-TRK-04 A1, read-only. Requires shipment:track_exceptions; the session, permission and branch/warehouse grants are re-read in one snapshot. A shipment is visible tenant-wide (Owner or search:tenant_wide) or when every branch or warehouse it names is granted; one naming neither is visible tenant-wide only. Foreign, missing, out-of-scope and malformed ids return the same 404. Events are newest first by occurred_at (then received_at, then id), at most 200; raw payloads are never returned. current_status is the canonical status of the event that occurred last, or the stored shipment status when there is no event. Freshness is NO_EVENTS without events, FINAL for DELIVERED, RETURNED, CANCELLED, LOST and DAMAGED, STALE when the last event was received more than 24 hours before meta.evaluated_at, else FRESH. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR.
     */
    get: operations['getTracking'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/findings': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List every audit finding recorded for one waybill, each with its rule and evidence
     * @description FEAT-AUD-07 A1, read-only. Requires reconciliation:run_review_audit (platform sessions are refused); the session, permission and branch/warehouse grants are re-read in one snapshot. A shipment is visible tenant-wide (Owner or search:tenant_wide) or when every branch or warehouse it names is granted; one naming neither is visible tenant-wide only. Foreign, missing, out-of-scope and malformed ids return the same 404. A waybill has zero to many findings, oldest first (created_at, then id), at most 200 listed; finding_count is the total. Each finding names its rule and the evidence that explains it: the expected figure from the shipment and the observed figure from the cited carrier statement row of this shop and waybill (else the shipment record). Responses are Cache-Control private, no-store and carry no ETag. A request body is discarded unread.
     */
    get: operations['listShipmentFindings'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/reports/dashboard': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read today's order, exception and return counts for the caller's role dashboard
     * @description FEAT-DASH-01 A1, read-only. Requires order:view; the session, permission and branch/warehouse grants are re-read in one snapshot. Counts the session shop's source orders whose created_at lies between 00:00 of the current Asia/Ho_Chi_Minh calendar day (business_date), or of six days earlier, and the database clock (meta.evaluated_at), inclusive; a created_at later than meta.evaluated_at is never counted. Only orders the caller may read are counted: every order for a tenant-wide reader (Owner or search:tenant_wide, scope SHOP), otherwise those whose every named branch or warehouse is granted (scope GRANTED); an order naming neither is counted for tenant-wide readers only. FEAT-DASH-01 A2: the exceptions section is filled only when the same live permission set holds shipment:track_exceptions, and the returns section only with shipment:receive_return; otherwise it is null and not read. Both apply the same branch/warehouse rule to the case's or the shipment's own branch and warehouse. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR.
     */
    get: operations['getRoleDashboard'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/expected-fee': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Calculate one shipment's expected freight from its approved rate version or rate card
     * @description FEAT-AUD-01 A1, read-only. Requires reconciliation:run_review_audit and reconciliation:view_contract_rates, re-read with the session and branch/warehouse grants in one snapshot; visibility follows the order read rule (as getTracking). Foreign, missing, out-of-scope and malformed ids return the same 404. The rate card is the shop's card for the shipment's carrier account in force on the shipment's Vietnam calendar date; two such cards are RATE_AMBIGUOUS, none is NO_RATE. The route is INTRA_PROVINCE when the warehouse province equals the recipient province, else INTER_PROVINCE; unknown is DATA_INCOMPLETE. Weight is the carrier charged weight when reported, else the larger of the declared and volumetric (L x W x H cm x 1000 / divisor, rounded up) weights. A tier covers weights above weight_from_g up to weight_to_g; its fee is base_fee plus step_fee per started step_weight_g above weight_from_g. Only CALCULATED carries an amount (integer VND). A foundation rate card result is never authoritative (BR-RATE-01). Slice A2: when the caller's carrier account grant covers the shipment's account, the service is the one service code of the order's quote snapshots for that account, and an APPROVED rate version of that account and service covers the Vietnam date, the result is computed from that version alone (FEAT-RATE-05 calculation; zone INTRA_PROVINCE for a same-province route, else ZONE_UNRESOLVED) with BASE_FREIGHT and VAT components, rate_card null and authoritative true when CALCULATED. Otherwise the rate card result is returned and rate_version_status says why no approved version applied. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR.
     */
    get: operations['getShipmentExpectedFee'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/audit-runs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Run an immutable audit of one shipment's expected fee
     * @description FEAT-AUD-08 A1. The run stores the inputs (shipment weights, dimensions, origin and destination provinces, route) and rules (rule set and version, rate date, rate cards and tiers) it read, and the expected-fee result calculated from that snapshot alone; the stored run is never rewritten. Every run with a new Idempotency-Key is a new run: run_number is the shipment's next number and previous_run_id links the latest earlier run. The request is checked in this order: 1. a request with a body is 400 VALIDATION_ERROR, unread (D9); 2. the session and both reconciliation:run_review_audit and reconciliation:view_contract_rates are re-read under the actor locks with every session rule in one snapshot (401 / 403); 3. the shipment in this request is resolved by the order read rule (as getShipmentExpectedFee): a foreign, missing, out-of-scope or malformed id is the same audited 404 RESOURCE_NOT_FOUND whatever the Idempotency-Key, absent or invalid included; 4. the Idempotency-Key is validated (400 VALIDATION_ERROR); 5. a key already used replays its run with 200 when it names this shipment, and is 409 IDEMPOTENCY_CONFLICT when it names a different shipment; 6. otherwise a new run is created with 201, and losing a concurrent run twice is 409 AUDIT_RUN_CONFLICT (retryable). Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['createShipmentAuditRun'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-runs/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read one stored audit run exactly as it ran
     * @description FEAT-AUD-08 A1, read-only. Same permissions as createShipmentAuditRun, re-read with the session and grants in one snapshot; the run is visible only while its shipment is in the actor's order read scope. Foreign, missing, out-of-scope and malformed ids return the same 404. A request with a body gets 400 VALIDATION_ERROR. Responses are Cache-Control private, no-store and carry no ETag.
     */
    get: operations['getAuditRun'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/fee-discrepancies': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Compare each fee component a carrier statement charged for one shipment with the expected fee
     * @description FEAT-AUD-03 A1, read-only. Same permissions, snapshot, order read rule and audited 404 as getShipmentExpectedFee; the shipment's carrier account must also be inside the actor's carrier account grants, otherwise the same 404. Lines are the shop's lines (not ERROR) of STAGED carrier statement imports on the shipment's carrier account whose normalized waybill equals the tracking code, ordered by import revision then row number; at most 50 are returned (lines_truncated) and counts and suspected amounts cover the returned lines. Each line compares FREIGHT, SURCHARGE, COD_FEE, INSURANCE, RETURN and VAT separately. FREIGHT expects the getShipmentExpectedFee base freight computed with the weight the line charged (else the shipment's own weight); RETURN expects 0 for a DELIVERED shipment. A2: VAT expects the VAT of the line's five charged non-VAT columns under the VAT terms of the shop's APPROVED rate versions on the shipment's carrier account covering its Vietnam calendar date (every service; vat_rule). Exclusive prices: base x bps / 10000; inclusive prices: base - base x 10000 / (10000 + bps); rounded as vat_rounding says. No covering approved version is NO_APPROVED_RATE, versions disagreeing on VAT terms are RATE_VERSION_AMBIGUOUS, a null non-VAT column is VAT_BASE_INCOMPLETE (all UNVERIFIABLE). SURCHARGE, COD_FEE, INSURANCE and RETURN outside DELIVERED have no rule yet and are UNVERIFIABLE (NO_RULE). difference_vnd is charged minus expected (integer VND). Overcharges and undercharges are summed separately, never netted. authoritative is always false (BR-RATE-01): findings are suspected only. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR.
     */
    get: operations['getShipmentFeeDiscrepancies'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/waybill-matches': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Exact match of one waybill, then of one source order id, within one carrier account (FEAT-MAT-01, FEAT-MAT-02)
     * @description FEAT-MAT-01 A1, read-only. Requires reconciliation:run_review_audit; the session, permission, account grants and branch/warehouse grants are re-read in one snapshot. The waybill is normalized (version 1: surrounding whitespace dropped, ASCII letters upper-cased) and compared with the shipments of the given carrier account only, never another account or shop. Exactly one shipment whose stored code normalizes to the same value is MATCHED; none is NO_MATCH; two or more (or more than 20 candidates) is AMBIGUOUS with no shipment. A foreign, missing or out-of-scope account, and a match on a shipment outside the caller's branch/warehouse scope, return the same 404. FEAT-MAT-02: only when the primary rule finds nothing and source_order_id is given, the shipments of the same account whose order code is exactly that id are candidates (rule SECONDARY_EXACT); exactly one is MATCHED, none is NO_MATCH with reason NO_CANDIDATE, two or more (or more than 20) is AMBIGUOUS with reason AMBIGUOUS_CANDIDATES. A primary AMBIGUOUS is never resolved by the secondary rule; a primary NO_MATCH without source_order_id has reason NO_SOURCE_ORDER_ID. Responses are Cache-Control private, no-store and carry no ETag. A request with a body, an unknown or repeated parameter, or a malformed value gets 400 VALIDATION_ERROR without echoing the value.
     */
    get: operations['matchWaybill'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/waybill-processing-statuses': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Processing status of one waybill of one carrier account (FEAT-MAT-04)
     * @description FEAT-MAT-04 A1, read-only. Same permission (reconciliation:run_review_audit), snapshot, parameters, normalization, account and branch/warehouse scope rules as matchWaybill. The source side is the FEAT-MAT-01 primary exact rule over the account's shipments; the carrier side is the lines of the account's carrier statement imports (FEAT-IMP-04) that carry the normalized waybill. Exactly one status, first rule that applies: AMBIGUOUS when the exact rule is ambiguous; with a line of a STAGED statement, MATCHED when one shipment matches, else CARRIER_ONLY; with lines of BLOCKED statements only, DATA_INCOMPLETE; one shipment and no line, SOURCE_ONLY. A waybill neither side knows, a foreign, missing or out-of-scope account, and a matched shipment outside the caller's scope return the same 404. Responses are Cache-Control private, no-store and carry no ETag; a body, an unknown or repeated parameter or a malformed value gets 400 VALIDATION_ERROR without echoing the value.
     */
    get: operations['getWaybillProcessingStatus'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/claims/{id}/evidence': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Assemble the evidence already stored for one claim into the claim policy checklist
     * @description FEAT-CLM-02 A1, read-only. Requires claim:verify_submit; the session, permission and branch/warehouse grants are re-read in one snapshot. A claim is visible when its shipment passes the order read rule and every branch or warehouse the claim itself names is granted. Foreign, missing, out-of-scope and malformed ids return the same 404. The checklist always lists the seven ClaimPolicyEvidence codes in their fixed order. RETURN_RECEIPT_PHOTO counts active, unexpired return evidence uploads and a return record with stored receipt photos; DELIVERY_PROOF counts DELIVERED tracking events; CARRIER_STATEMENT counts carrier statement rows matched to the shipment or behind the claim's discrepancy. Records naming a branch or warehouse the reader is not granted are left out. The other codes have no stored source yet and are never available. Each item lists at most 20 sources, newest first, and says when more exist. Only ids and times are returned, never file names, links or contents. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR. FEAT-CLM-02 A2: the shop's APPROVED claim policy version for the shipment's carrier and the claim type, in force on the Asia/Ho_Chi_Minh local day the claim was created, is read in the same snapshot. Each item it lists is marked required and completeness says COMPLETE or INCOMPLETE (with the missing codes) over the evidence this reader may see. When no single approved version applies the checklist is still returned, nothing is required and the verdict is UNKNOWN with a reason.
     */
    get: operations['getClaimEvidence'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/exceptions/{id}/assignment': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Assign or acknowledge one delivery exception case
     * @description FEAT-EXC-03 A1. Requires shipment:track_exceptions; the actor row, session and permissions are locked and re-read in one repeatable-read snapshot. The caller must be able to read the case (Owner, search:tenant_wide, or every branch or warehouse it names granted) or it is 404, like foreign, missing and malformed ids; changing it needs branch and warehouse grants (tenant-wide search never grants a write; a case naming no place needs every branch and warehouse) or it is 403 SCOPE_FORBIDDEN. The assignee must be an active user of the same shop holding shipment:track_exceptions who can read the case, else 400 ASSIGNEE_NOT_ELIGIBLE. Assigning an OPEN case makes it ASSIGNED; other working states keep their state; RESCUED, RETURNED and UNRESOLVED cases are 409 CASE_CLOSED. A command naming the current owner of a non-OPEN case returns the case unchanged; otherwise `version` must equal the case version or the answer is 409 VERSION_CONFLICT with current_version. Each change increments the version and writes one audit row. The body must be JSON without repeated keys and with integer numbers only. Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['assignExceptionCase'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/reports/exception-outcomes': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Rescue success, time to outcome and prevented returns of delivery exceptions
     * @description FEAT-EXC-05 A1, read-only. Requires shipment:track_exceptions; the session, permission and branch/warehouse grants are re-read in one snapshot before the query string is read. Counts the shop's exception cases created in [from, to) that the caller may read: tenant-wide (Owner or search:tenant_wide), or every branch or warehouse a case names is granted; a case naming neither counts for tenant-wide readers only, and a stored reference matching no shop row is covered only by a '*' grant (the order read rule). Statuses fold into open (OPEN, ASSIGNED, CONTACTING, WAITING_CUSTOMER, REATTEMPT_REQUESTED, WAITING_REATTEMPT), rescued (RESCUED), returned (RETURNING, RETURNED) and unresolved (UNRESOLVED). rescue_rate_bps is rescued per resolved case in whole basis points, rounded down; avg_seconds_to_outcome averages updated_at minus created_at over resolved cases; both are null with no resolved case. prevented_returns counts rescued DELIVERY_FAIL cases. Bounds are exact with every fractional digit, and window restates the requested instants in UTC. Defaults to the 30 days before meta.evaluated_at; at most 92 days; UTC instants must fall in years 0000-9999. Unknown, repeated or non-RFC 3339 parameters and a body get 400 VALIDATION_ERROR. Responses are Cache-Control private, no-store, without ETag.
     */
    get: operations['getExceptionOutcomes'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/exception-detection': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Evaluate one shipment and open its delivery exception case when a rule fires
     * @description FEAT-EXC-01 A1. Requires shipment:track_exceptions; the actor, role and permissions are locked and re-read with the session (ACTIVE, not revoked, absolute expiry, inactivity limit) before the id is used. The shipment must be the session shop's and, unless the caller holds every branch and warehouse, its own branch and warehouse must be granted (search:tenant_wide does not widen this write). Foreign, missing, out-of-scope and malformed ids return the same 404. The basis is the event that occurred last (occurred_at, then received_at, then id); without an event nothing is detected. PICKING for at least 24 hours since occurred_at opens PICKUP_DELAY with deadline occurred_at + 30 hours; IN_TRANSIT for at least 48 hours opens STUCK_IN_TRANSIT with deadline occurred_at + 96 hours; time is the database clock (meta.evaluated_at). One case exists per shipment and type: when it already exists, whatever its status, it is returned unchanged with opened false, unless the branch or warehouse stored on that case is outside the caller's grants, which returns the same 404 (audited). The request takes no body (400 VALIDATION_ERROR). Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['detectShipmentExceptions'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/tracking/events': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Page through one shipment's events, newest first, after a cursor
     * @description FEAT-TRK-04 A2, read-only. Same permission, snapshot, scope, 404 and no-store rules as getTracking. Events are in the timeline order (occurred_at, then received_at, then id, all descending) and strictly older than the event named by before; without before the page starts at the newest event. limit is 1 to 200 (default 50). next_cursor is the id to pass as before for the next page, or null when this page reaches the oldest event. Raw payloads are never returned. The permission is checked before the parameters: a malformed before or limit, or a before naming no event of this shipment, is 400 VALIDATION_ERROR. A request with a body gets 400 VALIDATION_ERROR.
     */
    get: operations['listTrackingEvents'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/tracking/waybills/{waybill}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read a shipment's timeline by the shop's waybill code
     * @description FEAT-TRK-04 A2, read-only. Returns the getTracking view of the shop's shipment with this waybill, with the same permission, snapshot, scope, freshness and no-store rules. The code is matched in its stored form (NFC, whitespace removed, upper case); one that cannot be a stored code (empty, over 128 characters, characters other than A-Z, 0-9, dot, hyphen and underscore) is treated as unknown. The optional carrier accepts the canonical codes and their aliases (VTP, JT_EXPRESS) in any case; a repeated or unknown carrier is 400 VALIDATION_ERROR, checked after the permission. Foreign, missing, out-of-scope, other-carrier and malformed codes return the same 404, audited without the code.
     */
    get: operations['getTrackingByWaybill'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/findings/{id}/case': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read the case of a finding
     * @description FEAT-CAS-01 A1, read-only. Requires reconciliation:run_review_audit; the session, user, permission and grants are re-read with ordinary reads in one RepeatableRead snapshot. The finding must be visible under the order read rule (tenant-wide for the Owner or search:tenant_wide, else every branch or warehouse it names is granted). Foreign, missing, out-of-scope and malformed ids return 404 RESOURCE_NOT_FOUND; a visible finding without a case returns 404 CASE_NOT_OPENED. The request takes no body (400 VALIDATION_ERROR). Responses are Cache-Control private, no-store and carry no ETag.
     */
    get: operations['getFindingCase'];
    put?: never;
    /**
     * Open the one case of a finding, or return the case it already has
     * @description FEAT-CAS-01 A1. Requires reconciliation:run_review_audit; the session, user, permission and branch/warehouse grants are re-read in one RepeatableRead snapshot after the actor rows are locked. Each finding has exactly one case (BR-CAS-01): the first open returns 201 with a SUSPECTED case whose suspected_vnd is the finding amount in integer VND; any later open returns 200 with the existing case. The finding must be in the caller's branch and warehouse scope; search:tenant_wide does not widen this write. Foreign, missing, out-of-scope and malformed ids return 404 RESOURCE_NOT_FOUND. The request takes no body (400 VALIDATION_ERROR). A concurrent open that loses twice returns 409 CONFLICT (retryable). An amount outside 0..9007199254740991 fails closed with a non-retryable 500. Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['openFindingCase'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/findings/{id}/case/transitions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Move the case of a finding along one decided edge of the discrepancy-case machine
     * @description FEAT-CAS-03 A1. Requires reconciliation:run_review_audit and claim:verify_submit; the session, user, permissions and branch/warehouse grants are re-read in one RepeatableRead snapshot after the actor rows are locked, and the finding must be in the caller's write scope (search:tenant_wide does not widen it). The body names the state the caller saw (from) and the decided state (to). Accepted edges are SUSPECTED to NEEDS_DATA, INTERNALLY_VERIFIED or DISMISSED; NEEDS_DATA to SUSPECTED; INTERNALLY_VERIFIED to READY_TO_SUBMIT; READY_TO_SUBMIT to SUBMITTED; SUBMITTED to CARRIER_ACCEPTED_FULL, CARRIER_ACCEPTED_PARTIAL or CARRIER_REJECTED; CARRIER_ACCEPTED_FULL to ACCEPTED_UNPAID; CARRIER_ACCEPTED_PARTIAL to SUPPLEMENTING or ACCEPTED_UNPAID; CARRIER_REJECTED to SUPPLEMENTING or CLOSED_UNRECOVERED; SUPPLEMENTING to SUBMITTED; and (FEAT-CAS-03 A2) RECOVERED_FULL to CLOSED_RECOVERED, only while received_vnd equals accepted_vnd. Any other pair returns 409 TRANSITION_NOT_ALLOWED: the edges into PARTIALLY_RECOVERED and RECOVERED_FULL follow recorded recovery installments (recordFindingCaseRecovery). A case already in the decided state returns 200 and writes nothing; a case no longer in from returns 409 CASE_STATE_CHANGED (non-retryable: read the case again). Foreign, missing, out-of-scope and malformed ids return 404 RESOURCE_NOT_FOUND; a finding without a case 404 CASE_NOT_OPENED. Bodies over 1 KiB return 413; a body that is not uncompressed application/json returns 415; malformed JSON, a repeated key, a missing or unknown field or an unknown state returns 400 VALIDATION_ERROR. Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['transitionFindingCase'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/findings/{id}/case/money': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    /**
     * Record the verified or accepted amount of a case
     * @description FEAT-CAS-02 A1. Requires reconciliation:run_review_audit and claim:verify_submit; the session, user, permissions and grants are re-read in one RepeatableRead snapshot after the actor rows are locked. The four money levels stay separate (BR-CAS-02): each level named in the body is set to its own amount and no level is derived from another; suspected_vnd is not writable. received_vnd needs bank/payment evidence (BR-BNK-04), so it is not writable here: naming it is 400 VALIDATION_ERROR with field received_vnd, code EVIDENCE_REQUIRED. The finding must be in the caller's branch and warehouse scope (search:tenant_wide does not widen this write). Foreign, missing, out-of-scope and malformed ids return 404 RESOURCE_NOT_FOUND; a finding without a case returns 404 CASE_NOT_OPENED; a DISMISSED or CLOSED case returns 409 CASE_CLOSED; changing accepted_vnd once a recovery installment is recorded returns 409 RECOVERY_STARTED (FEAT-CAS-03 A2). The body must be application/json (UTF-8) of at most 1024 bytes without repeated keys, and every amount an integer literal; otherwise 400 VALIDATION_ERROR (413 PAYLOAD_TOO_LARGE when larger). An unchanged request writes nothing. Responses are Cache-Control private, no-store and carry no ETag.
     */
    patch: operations['updateFindingCaseMoney'];
    trace?: never;
  };
  '/findings/{id}/case/recoveries': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the recovery installments of a finding case
     * @description FEAT-CAS-03 A2, read-only. Requires reconciliation:run_review_audit; the session, user, permission and grants are re-read with ordinary reads in one RepeatableRead snapshot, and the finding must be visible under the order read rule. Returns the case and every recovery installment, oldest received first. Foreign, missing, out-of-scope and malformed ids return 404 RESOURCE_NOT_FOUND; a visible finding without a case returns 404 CASE_NOT_OPENED. The request takes no body (400 VALIDATION_ERROR). Responses are Cache-Control private, no-store and carry no ETag.
     */
    get: operations['listFindingCaseRecoveries'];
    put?: never;
    /**
     * Record one recovery installment of an accepted case from an inbound bank line
     * @description FEAT-CAS-03 A2. Requires reconciliation:run_review_audit, claim:verify_submit and reconciliation:allocate_bank_receipt, re-read live after the actor rows are locked; the finding must be in the caller's branch and warehouse write scope (search:tenant_wide does not widen it). The installment is proven by a bank statement line of the session shop (BR-BNK-04): a line of a STAGED import, CREDIT, not ERROR and not a duplicate (else 409 LINE_NOT_ELIGIBLE); a foreign or missing line returns 404 RESOURCE_NOT_FOUND with field bank_line_id. The line's allocations plus every installment on it may not exceed its amount (409 LINE_AMOUNT_EXCEEDED). The case must be ACCEPTED_UNPAID or PARTIALLY_RECOVERED (409 CASE_NOT_RECOVERABLE) with accepted_vnd above zero (409 ACCEPTED_AMOUNT_MISSING), and the installments may not total more than accepted_vnd (409 RECOVERY_EXCEEDS_ACCEPTED). The case becomes PARTIALLY_RECOVERED below the accepted amount and RECOVERED_FULL at it, and received_vnd becomes the total; the installment's received_at is the line's posted time. The first record returns 201; the same line and amount again returns 200 and writes nothing; the same line with another amount returns 409 RECOVERY_EXISTS. Foreign, missing, out-of-scope and malformed finding ids return 404 RESOURCE_NOT_FOUND; a finding without a case returns 404 CASE_NOT_OPENED. The body must be application/json (UTF-8) of at most 1024 bytes without repeated keys and with integer literals (else 400 VALIDATION_ERROR, 413 when larger). Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['recordFindingCaseRecovery'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipments/{id}/recipient-links': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Issue a protected recipient tracking link for one shipment
     * @description FEAT-RECIP-01 A1. Requires shipment:track_exceptions and the same branch/warehouse read scope as getTracking; the session is re-checked and the actor, role and permissions are locked in one RepeatableRead transaction. Foreign, missing, out-of-scope and malformed ids return the same 404. Each call issues a new 256-bit token valid for 14 days; only its SHA-256 is stored and the token is returned once, here. The request takes no body (400 VALIDATION_ERROR otherwise). Responses are Cache-Control private, no-store, without ETag.
     */
    post: operations['createRecipientTrackingLink'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/recipient-tracking/{token}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Recipient-safe tracking view behind a protected link
     * @description FEAT-RECIP-01 A1, public and read-only: the token is the only grant. A malformed, unknown, expired or revoked token returns the same 404 RESOURCE_NOT_FOUND. Minimum necessary data: carrier, the waybill masked to its last four characters, canonical current status, freshness and at most 50 canonical events newest first; no shipment, order or shop id, no recipient contact, money, raw carrier text or payload. Current status and freshness follow getTracking. Responses are Cache-Control private, no-store, without ETag; success also sends Referrer-Policy no-referrer and X-Robots-Tag noindex. A request with a body (GET or HEAD) gets 400 VALIDATION_ERROR. Each read first consumes a per-client-IP limit of 120 per 60 seconds, before any token lookup; beyond it, or when the limit store is unavailable, the answer is 429 RATE_LIMITED with Retry-After.
     */
    get: operations['getRecipientTracking'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/recipient-tracking/{token}/actions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Record a recipient's reschedule or delivery instructions behind a protected link
     * @description FEAT-RECIP-02 A1, public: the recipient tracking link token is the only grant. Records the request (status RECORDED) without calling the carrier. RESCHEDULE takes a delivery_date from tomorrow to seven days ahead on the Vietnam calendar; DELIVERY_INSTRUCTIONS takes 1-200 characters of text without control characters. The closed body is read strictly (JSON media type, UTF-8, no duplicate key, at most 4 KiB) and validated before any lookup. A malformed, unknown, expired or revoked token returns the same 404 RESOURCE_NOT_FOUND. The shipment must be PICKING, IN_TRANSIT or OUT_FOR_DELIVERY (409 SHIPMENT_NOT_ACTIONABLE) and a link records at most 10 actions (409 ACTION_LIMIT_REACHED). The carrier capability is checked for the shipment's carrier account (REDELIVERY for RESCHEDULE, UPDATE for DELIVERY_INSTRUCTIONS): a refusal returns 422 UNSUPPORTED or PARTNER_CONFIRMATION_REQUIRED, or 503 TEMPORARILY_UNAVAILABLE (retryable), and records nothing. The same Idempotency-Key and body on the same link replay the recorded action with 200; the same key with another body returns 409 IDEMPOTENCY_CONFLICT. Each request first consumes a per-client-IP limit of 20 per 10 minutes (429 RATE_LIMITED with Retry-After). Responses are Cache-Control private, no-store, without ETag; success also sends Referrer-Policy no-referrer and X-Robots-Tag noindex.
     */
    post: operations['createRecipientAction'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/billing/carrier-statements/{id}/billable-events': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Record one billable event per waybill from a concluded carrier statement audit
     * @description FEAT-BIL-01 A1. Requires reconciliation:run_review_audit; the session, permission and branch/warehouse grants are re-checked under row locks. The statement must be RECONCILED or CLOSED (else 409 CONFLICT). Each waybill (the matched shipment's tracking code) with an exactly matched row on a shipment of the same shop and carrier account gets one event, keyed by shop + carrier account + waybill; a waybill already billed from any statement is never billed again. Fuzzy, ambiguous and unmatched rows are not billable. Repeating the command records nothing new and returns the same counts with recorded 0. No body is accepted (400). Foreign, missing, out-of-scope and malformed ids return the same 404. Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['recordBillableEvents'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/tracking/status-mappings/resolve': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Map one raw carrier tracking status to the canonical shipment status (FEAT-TRK-03)
     * @description Requires shipment:track_exceptions in the session's shop. Reads platform reference data only; nothing is persisted and no carrier is called. The carrier's mapping version in force at `at` (default: now) is the one with the latest effective_from at or before it. Only an exact key of that version maps; anything else is UNMAPPED with a null canonical_status and the raw status returned unchanged (BR-TRK-03), never guessed or taken from another version or carrier.
     */
    get: operations['resolveTrackingStatusMapping'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/tracking-status-mappings/versions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Publish a carrier's tracking status mapping version (FEAT-TRK-03 A2)
     * @description Only an active PLATFORM_ADMIN user without a shop; the session and role are re-read in the write transaction and the body is validated only after authorization. Stores one immutable version with its exact raw-to-canonical entries, source and evidence, and one platform audit row, all or nothing. effective_from defaults to the request time; a given start may not be in the past, and every start must be later than the carrier's latest version, so a publication never changes how a past instant reads. A repeated start or version label, or a start not after the latest, is 409 MAPPING_VERSION_CONFLICT and nothing is stored. The body is read before the global JSON parser: at most 1 MiB (413 PAYLOAD_TOO_LARGE), UTF-8 application/json only. Responses are Cache-Control private, no-store and carry no ETag.
     */
    post: operations['publishTrackingStatusMappingVersion'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/tracking-status-mappings/unmapped-statuses': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the carrier raw statuses no mapping version has read (FEAT-TRK-03 A3)
     * @description Only an active PLATFORM_ADMIN user without a shop; the session and role are re-read in the same snapshot as the queue, and the query is validated only after authorization. One row per carrier and raw status that ingestion met unmapped (BR-TRK-03), newest last_seen_at first, then id. Each row carries `current`, its reading at the request time through the carrier's version in force then, so a status a later version maps shows MAPPED with that version. Platform data only: no shop, shipment or payload. Read-only; any request body is refused before authentication. Responses are Cache-Control private, no-store and carry no ETag.
     */
    get: operations['listTrackingUnmappedStatuses'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/billing/usage-statement': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read the shop's usage statement for one month, one explained line per ledger entry
     * @description FEAT-BIL-02 A1. Requires reconciliation:run_review_audit and a shop-wide reader (the system Owner, search:tenant_wide, or grants on every branch and every warehouse); anyone else gets 403. The session, permission and grants are re-read in the same snapshot as the ledger. `period` is a calendar month in Vietnam time (UTC+07:00). The ledger holds every billable event recorded in the period (kind CHARGE, +1 unit, reason FIRST_CONCLUSIVE_AUDIT) and every adjustment made in it (WAIVER -1 or REINSTATEMENT +1 unit, with its reason), ordered by occurred_at then id; each line repeats the charge's evidence (statement, row, line number while the row exists, shipment and billing time). Totals cover the whole period; lines are paged. No body is accepted (400). Responses are Cache-Control private, no-store and carry no ETag.
     */
    get: operations['getUsageStatement'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/expected': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the shop's parcels on their way back that the warehouse has not received yet
     * @description FEAT-RET-01 A1, read-only. Requires shipment:receive_return; the session, permission and branch/warehouse grants are re-read in one snapshot before the query is validated. A shipment is expected back when its canonical status is RETURNING or RETURNED and the shop has no return record with received_at for it. A shipment is visible tenant-wide (Owner or search:tenant_wide) or when every branch or warehouse it names is granted; one naming neither is visible tenant-wide only. Order is oldest shipment first, then id. returning_since is the occurred_at of the earliest RETURNING event, or null. Raw payloads, recipient data and money are never returned. Unknown, repeated or malformed query keys return 400 VALIDATION_ERROR. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR.
     */
    get: operations['listExpectedReturns'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/billing/adjustments': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Waive or reinstate one billed waybill of a shop, once per Idempotency-Key
     * @description FEAT-BIL-02 A2, moved here by review-0912 P1-4 (the shop route POST /billing/adjustments is removed, so a shop cannot waive its own usage charges; shops keep reading adjustments on the usage statement). Only an active PLATFORM_ADMIN user without a shop, on a session that passed MFA, re-checked with its session locked in the writing transaction; anyone else gets 401 or 403 (403 MFA_REQUIRED for a password-only admin session) before the body is validated. A charge's net units stay 0 or 1: a WAIVER needs an unwaived charge and a REINSTATEMENT a waived one (409 INVALID_STATE_TRANSITION otherwise). The same Idempotency-Key and request (note included) return the stored adjustment with 200; the same key with another request is 409 IDEMPOTENCY_CONFLICT. A charge outside the path shop, or a malformed shop id, is 404. Each new adjustment writes one BILLING_ADJUSTED audit row in the shop's log (the operator as actor, the note as reason) in the same transaction, and appears in the usage statement of the month it was made. Responses are Cache-Control private, no-store.
     */
    post: operations['adjustBillableEvent'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/reports/carrier-performance': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Compare carriers by volume, delivery outcome, exceptions, returns and cost
     * @description FEAT-DASH-02 A1, read-only. Requires shipment:track_exceptions; the session, permission and branch/warehouse grants are re-read in one snapshot before the parameters are checked. Counts the session shop's non-draft shipments created between 00:00 of `from` and 24:00 of `to` (Asia/Ho_Chi_Minh calendar dates, inclusive; `to` defaults to today, `from` to 29 days before `to` but not before 1970-01-01; at most 92 days; `from` not after today; dates before 1970-01-01 are refused). Only shipments the caller may read count: every shipment for a tenant-wide reader (Owner or search:tenant_wide, scope SHOP), otherwise those whose every named branch or warehouse is granted (scope GRANTED); one naming neither counts for tenant-wide readers only. One row per carrier with at least one counted shipment, in the order GHN, GHTK, VIETTEL_POST, JT. Each shipment counts in one outcome by its current status; settled = delivered + returned + lost_or_damaged; rates are basis points rounded half up, null when their base is zero. Money is integer VND. Responses are Cache-Control private, no-store and carry no ETag. A request with a body, an unknown or repeated parameter, an invalid date or a date before 1970-01-01 gets 400 VALIDATION_ERROR.
     */
    get: operations['getCarrierPerformance'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-SET-01. Settlement policy versions of the session shop's carrier accounts inside the caller's carrier-account grants, newest version first within each carrier account. Requires reconciliation:view_contract_rates. */
    get: operations['listSettlementPolicies'];
    put?: never;
    /** @description FEAT-SET-01. Records the next DRAFT version for a carrier account of the session shop with its source, eligibility lag, batch schedule, holidays and transfer lag. A draft is never used to predict settlement milestones. The account must be inside the caller's carrier-account grants. Requires reconciliation:author_rate_policy. The body is read by a route-scoped reader: malformed JSON is 400, a body over 32 KiB is 413 and another media type, charset or content encoding is 415, each in the canonical envelope. */
    post: operations['createSettlementPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-SET-01. One version of the session shop; a foreign, unknown or out-of-grant id is 404. Requires reconciliation:view_contract_rates. */
    get: operations['getSettlementPolicy'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement/{id}/submit': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-SET-01 A2. Submits a DRAFT version for review (DRAFT -> PENDING_REVIEW); any other status is 409 INVALID_STATE_TRANSITION. Requires reconciliation:author_rate_policy. Takes no body or {}. A foreign, unknown, out-of-grant or malformed id is 404. A body is read by the route-scoped reader: malformed JSON is 400, over 32 KiB is 413 and another media type, charset or content encoding is 415. Deadlocks are retried, then 503 (retryable). */
    post: operations['submitSettlementPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement/{id}/approve': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-SET-01 A2. Approves a PENDING_REVIEW version (PENDING_REVIEW -> APPROVED). Requires reconciliation:approve_rate_policy by a user who neither created nor submitted the version (403 SELF_REVIEW_FORBIDDEN). An APPROVED version of the same carrier account whose inclusive effective range shares a day is 409 EFFECTIVE_RANGE_OVERLAP; another status is 409 INVALID_STATE_TRANSITION. Takes no body or {}. A foreign, unknown, out-of-grant or malformed id is 404. A body is read by the route-scoped reader: malformed JSON is 400, over 32 KiB is 413 and another media type, charset or content encoding is 415. Deadlocks are retried, then 503 (retryable). */
    post: operations['approveSettlementPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement/{id}/reject': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-SET-01 A2. Rejects a PENDING_REVIEW version with a reason (PENDING_REVIEW -> REJECTED). Requires reconciliation:approve_rate_policy by a user who neither created nor submitted the version (403 SELF_REVIEW_FORBIDDEN); another status is 409 INVALID_STATE_TRANSITION. The reason is kept as review_note and never written to the audit trail. A foreign, unknown, out-of-grant or malformed id is 404. A body is read by the route-scoped reader: malformed JSON is 400, over 32 KiB is 413 and another media type, charset or content encoding is 415. Deadlocks are retried, then 503 (retryable). */
    post: operations['rejectSettlementPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/missing-statements': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-MIS-01 A2. One page of the session shop's delivered waybills that have no matched or manually linked carrier statement line, oldest delivery first (undated first), each with its missing-statement state computed at the server clock, the reason code of DATA_INCOMPLETE, the predicted milestones A, B and C and the approved settlement policy version in force on the delivery day. Only waybills visible under the caller's branch and warehouse scope whose carrier account is inside the caller's carrier-account grants are listed; a carrier_account_id outside them gives an empty page. Requires reconciliation:run_review_audit or reconciliation:view_audit. A request body is ignored. */
    get: operations['listMissingStatements'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/missing-statements/{shipment_id}/history': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-MIS-02 A3a. Up to 50 immutable evaluations of the session shop's waybill, newest sequence first. Use next_before_sequence to read older entries. Requires reconciliation:run_review_audit or reconciliation:view_audit and current shipment location and carrier-account grants. Unknown and out-of-scope waybills share the same 404. A visible waybill with no history has an empty list. A request body is ignored. */
    get: operations['listMissingStatementHistory'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-periods': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-BAT-01. Settlement periods of the session shop, latest period_start first. Requires reconciliation:run_review_audit. */
    get: operations['listAuditPeriods'];
    put?: never;
    /** @description FEAT-BAT-01. Opens a settlement period (inclusive dates, at most 366 days) for a carrier account of the session shop. Periods of one account never overlap (409 PERIOD_OVERLAP); a foreign or unknown account is 404. Requires reconciliation:run_review_audit. */
    post: operations['createAuditPeriod'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-periods/{id}/settlement-batches': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-BAT-02. Batches of a period of the session shop, newest first, each with its independent carrier transfer and bank statuses. Requires reconciliation:run_review_audit. FEAT-BAT-01 A2: `totals` covers every batch of the period, not only the page; a period whose carrier account is outside the caller's account and warehouse grants is 404. */
    get: operations['listSettlementBatches'];
    put?: never;
    /** @description FEAT-BAT-02. Registers a carrier batch with its control amount in an open period: carrier_transfer_status NOT_REPORTED and bank_status NO_DATA. A batch reference is unique per carrier account (409 BATCH_EXISTS); a closed period is 409 PERIOD_CLOSED. Requires reconciliation:import_settlement_bank. */
    post: operations['createSettlementBatch'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-periods/{id}/settlement-batches/{batchId}/carrier-transfer': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-BAT-02. Carrier dimension only: NOT_REPORTED to REPORTED with the report day; the bank status is not changed. The same day again returns the batch unchanged; another day is 409 ALREADY_REPORTED. Requires reconciliation:import_settlement_bank. */
    post: operations['reportSettlementBatchTransfer'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-periods/{id}/settlement-batches/{batchId}/bank-match': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-BAT-02. Bank dimension only: records the bank total for the batch. 0 is UNMATCHED; otherwise MATCHED_FULL, RECEIVED_SHORT or RECEIVED_OVER against carrier_reported_amount_vnd, whatever the carrier transfer status. The carrier status is not changed. Requires reconciliation:allocate_bank_receipt. */
    post: operations['recordSettlementBatchBankMatch'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-periods/{id}/settlement-batches/{batchId}/waybills': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-BAT-01 A3. Member waybills of a settlement batch (the settlement lines promoted from a carrier statement), ordered by statement row, each with COD, fee total and net. totals cover every line of the batch on every page and flag whether the line net sum equals the batch control amount (MATCHED, MISMATCH or NO_LINES). A period outside the actor's carrier-account or warehouse grants, another shop's period or batch, or a batch of another period is 404. Requires reconciliation:run_review_audit. */
    get: operations['listSettlementBatchWaybills'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-periods/{id}/settlement-batches/{batchId}/waybills/{lineId}/drill-down': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-REP-01 A2. One member line of a settlement batch with the source it came from: the summary exactly as listSettlementBatchWaybills shows it, the net rule FEAT-BAT-01/D16 with the fee components the carrier reported, the staged statement row (row number, status, batch reference, row SHA-256) and the imported file revision with its promotion and held raw file. The raw carrier payload, row issues, storage path and file name are never returned. A period outside the actor's carrier-account or warehouse grants, another shop's period, batch or line, a batch of another period or a line of another batch is 404. Any query parameter is 400 on query. Requires reconciliation:run_review_audit. */
    get: operations['getSettlementLineDrillDown'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-periods/{id}/close': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-BAT-03. Closes an OPEN settlement period of the session shop (409 PERIOD_CLOSED when it is already closed). The same Idempotency-Key with the same command returns the first answer; with another command it is 409 IDEMPOTENCY_CONFLICT. A foreign, unknown or malformed id is 404. Requires reconciliation:run_review_audit. The body is absent or an empty object. */
    post: operations['closeAuditPeriod'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-periods/{id}/reopen': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-BAT-03. Reopens a CLOSED settlement period of the session shop with a reason code and a note (409 PERIOD_NOT_CLOSED when it is open). Idempotency and 404 as for close. Requires the finance approver grant reconciliation:approve_rate_policy. */
    post: operations['reopenAuditPeriod'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-periods/{id}/runs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['runAudit'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-statements/imports/{import_id}/match-suggestions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-BNK-02 A1. Suggests carrier settlement batches for the inbound transactions of one STAGED bank statement import of the session shop. A batch of a STAGED carrier statement for an account in the caller's scope is suggested when its net transfer (COD minus fees) equals the amount exactly and the transaction was posted (Vietnam date) on the batch's last reported day or up to 14 days later; a payer name whose masked initials name the carrier raises the confidence. A batch whose reference equals the transfer reference exactly is left to the exact-reference match. Suggestions are read-only: nothing is linked until a person confirms one. Takes no body. Requires reconciliation:allocate_bank_receipt. */
    get: operations['listBankMatchSuggestions'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-statements/imports/{import_id}/match-suggestions/decisions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-BNK-02 A2. A person confirms one suggested carrier batch for one inbound transaction of a STAGED bank statement import, which creates a link of kind SUGGESTED, or rejects it with a reason, which hides that candidate from the suggestion read. Only a current suggestion (A1 rules, recomputed under the shop lock) can be decided; 409 SUGGESTION_NOT_AVAILABLE otherwise. The same decision again is answered 200 with replayed true and writes nothing; a line linked otherwise is 409 LINE_ALREADY_LINKED, a rejected candidate confirmed or rejected with another reason is 409 SUGGESTION_REJECTED. An account outside the caller's grants is the same 404 as an unknown one. Requires reconciliation:allocate_bank_receipt and a shop session. */
    post: operations['decideBankMatchSuggestion'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-statements/imports': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-IMP-05 A2. Bank statement imports of the session shop, newest revision first, with their stored counts, status, file hash and rule versions; issues are read per import. Every query parameter may appear at most once; an unknown or repeated parameter is 400. Requires reconciliation:import_settlement_bank and a shop session. The request takes no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['listBankStatementImports'];
    put?: never;
    /** @description FEAT-IMP-05. Validates a bank statement CSV (template v1) for the session shop and stages its transactions with line lineage: row number, redacted raw payload and hash per line, amounts in integer VND. A transaction id already staged with the same content is a duplicate (warning); with other content it blocks the import. Outbound counterparty names and free-text descriptions are never stored outside the private raw file; inbound names are masked. Any blocking line issue makes the whole import BLOCKED; nothing is promoted. The same file returns the stored import with 200. Requires reconciliation:import_settlement_bank. */
    post: operations['importBankStatement'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-statements/imports/{import_id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-IMP-05 A2. One bank statement import as the upload answered it, with the issues of its first 100 lines that have any. Malformed, unknown and other-shop ids return the same 404. Takes no query parameter. Every query parameter may appear at most once; an unknown or repeated parameter is 400. Requires reconciliation:import_settlement_bank and a shop session. The request takes no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['getBankStatementImport'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-statements/imports/{import_id}/lines': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-IMP-05 A2. Stored lines of one bank statement import in row order, with masked fields only: integer VND, the stored instant, the masked inbound counterparty, the redacted raw cells (never an outbound name or a description), raw and canonical hashes and every issue of the line. Filters combine with AND: line status, direction, and an issue code the line carries. Malformed, unknown and other-shop ids return the same 404. Every query parameter may appear at most once; an unknown or repeated parameter is 400. Requires reconciliation:import_settlement_bank and a shop session. The request takes no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['listBankStatementImportLines'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-statements/imports/{import_id}/exact-matches': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-BNK-01. Links each inbound transaction of a STAGED bank statement import to the carrier settlement batch whose reference equals its transfer reference exactly (BR-BNK-01): no trimming, case folding or substring search. A link is made only when exactly one batch of the shop's STAGED carrier statements carries the reference and its carrier account is in the caller's scope; two or more batches are AMBIGUOUS and left for review; none, or one outside the caller's scope, is NO_MATCH. Error, duplicate, outbound and reference-less lines are not eligible. A transaction already linked is ALREADY_MATCHED, so a re-run creates no second link; one a Finance approver unlinked (FEAT-BNK-01 A2) is UNLINKED and never linked again. The link carries no amount (allocation is FEAT-BNK-03). The command takes no body. Requires reconciliation:allocate_bank_receipt. */
    post: operations['runBankExactMatch'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/findings/{id}/case/periods': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the settlement periods a finding case was carried into
     * @description FEAT-CAS-04 A1, read-only. Requires reconciliation:run_review_audit; the session, user, permission and grants are re-read with ordinary reads in one RepeatableRead snapshot. The finding must be visible under the order read rule. Returns the case's origin period (the Vietnam calendar month it was opened in) and every period it was carried into, oldest first. Foreign, missing, out-of-scope and malformed ids return 404 RESOURCE_NOT_FOUND; a visible finding without a case returns 404 CASE_NOT_OPENED. The request takes no body (400 VALIDATION_ERROR). Responses are Cache-Control private, no-store and carry no ETag.
     */
    get: operations['listFindingCasePeriods'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/findings/{id}/case/periods/{period}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    /**
     * Carry a finding case forward into a settlement period
     * @description FEAT-CAS-04 A1. Carry-forward is a case-period link, not a case state (BR-CAS-03): it is allowed in every case state and never changes the case status. Requires reconciliation:run_review_audit; the session, user, permission and grants are re-read in one RepeatableRead snapshot after the actor rows are locked, and the finding must be in the caller's branch and warehouse scope (search:tenant_wide does not widen this write). The period is a YYYY-MM month after the case's origin period and no later than the month after the current Vietnam month; otherwise 400 VALIDATION_ERROR with field period and code INVALID_FORMAT, NOT_AFTER_ORIGIN or TOO_FAR_AHEAD. The first carry into a period returns 201; a repeat returns 200 and writes nothing. A concurrent carry that loses twice returns 409 CONFLICT (retryable). Foreign, missing, out-of-scope and malformed ids return 404 RESOURCE_NOT_FOUND; a visible finding without a case returns 404 CASE_NOT_OPENED. The request takes no body (400 VALIDATION_ERROR). Responses are Cache-Control private, no-store and carry no ETag.
     */
    put: operations['carryFindingCaseForward'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-reference-matches': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-BNK-01 A2. Lists the exact-reference links of one bank statement import (import_id, any status, in bank row order) or of one carrier batch (carrier_account_id with batch_ref, exact, oldest first), at most 200 with has_more. Exactly one selector. Only links whose carrier account is inside the caller's grants are listed. An unknown, malformed or foreign import, and an unknown, foreign or out-of-scope account, are each one identical 404. A link carries no amount. Requires reconciliation:allocate_bank_receipt. */
    get: operations['listBankReferenceMatches'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-reference-matches/{id}/unlink': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-BNK-01 A2. A Finance approver removes an exact-reference link with a listed reason code and a note: the link is kept, every field copied, as an unlink record and removed from the live links. The exact-reference run never links that transaction again (outcome UNLINKED). Unlinking the same link again with the same reason code and note returns the stored unlink with 200; anything else is 409 MATCH_UNLINKED. Requires reconciliation:allocate_bank_receipt and the Finance approver grant reconciliation:approve_rate_policy; a link of an account outside the caller's grants is not found. */
    post: operations['unlinkBankReferenceMatch'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-statements/imports/{import_id}/promotion': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-IMP-05 A3. Promotes a STAGED bank statement import of the session shop into bank transactions: one per line without a blocking issue that is not a duplicate, inbound and outbound alike, with the transaction id, posting instant, integer VND amount, direction, transfer reference as staged, masked inbound counterparty and lineage to the staged line. A transaction id is promoted once per shop; if one is already held the request is 409 TRANSACTION_ALREADY_PROMOTED and nothing is written. A BLOCKED import is 409 IMPORT_NOT_STAGED. The promotion records actor, time, counts and the FEAT-IMP-01 raw source file of the same checksum when held; a replay returns it with 200 and writes nothing. The import stays STAGED. Malformed, unknown and other shops' ids are the same 404. The command takes no body. Requires reconciliation:import_settlement_bank. */
    post: operations['promoteBankStatementImport'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-allocations': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-BNK-03 A2. Lists the live allocations of one side of the many-to-many, oldest first, at most 200 with has_more: a bank line (bank_line_id), or a carrier batch (carrier_account_id with batch_ref, the account's latest STAGED carrier statement revision that carries it). Exactly one selector. The line side counts every link of the line in its totals and lists only links to carrier accounts inside the caller's grants; a DEBIT, ERROR or duplicate line is 409 LINE_NOT_ELIGIBLE. The batch side answers an out-of-scope account and an unknown reference with the same 404 and flags over_allocated when a later carrier revision lowered the batch net below what is allocated. Requires reconciliation:allocate_bank_receipt. */
    get: operations['listBankAllocations'];
    put?: never;
    /** @description FEAT-BNK-03. Confirms the allocation of part of one inbound bank line (a non-duplicate CREDIT line of a STAGED bank statement import) to one carrier settlement batch: the batch reference of the carrier account's latest STAGED carrier statement revision that carries it. A line may be split across batches and a batch paid by several lines; each link keeps its own amount in integer VND. The sum allocated from a line never exceeds its amount and the sum allocated to a batch never exceeds its net transfer (COD minus fees). The same link with the same amount returns the stored allocation with 200; another amount is 409 ALLOCATION_EXISTS. Requires reconciliation:allocate_bank_receipt; carrier accounts outside the caller's grants are not found. FEAT-BAT-03 A2: a new link to a batch reference that has a settlement batch in a CLOSED settlement period, whether promoted from a statement or registered by hand, is 409 PERIOD_CLOSED; a replay of an existing link still returns it. */
    post: operations['allocateBankLine'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/bank-allocations/{id}/reverse': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-BNK-03 A2. A Finance approver reverses a confirmed allocation with a listed reason code and a note: the link is kept, every field copied, as a reversal record and removed from the live allocations, which frees its amount on both sides. Reversing the same link again with the same reason code and note returns the stored reversal with 200; anything else is 409 ALLOCATION_REVERSED. Requires reconciliation:allocate_bank_receipt and the Finance approver grant reconciliation:approve_rate_policy; a link of an account outside the caller's grants is not found. FEAT-BAT-03 A2: a link of a batch reference that has a settlement batch in a CLOSED settlement period, whether promoted from a statement or registered by hand, is 409 PERIOD_CLOSED and stays; a replay of a completed reversal still returns it. */
    post: operations['reverseBankAllocation'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/batches/{id}/bank-allocations': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['allocateBankTransaction'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/cases/{id}/transitions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['transitionCase'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/privacy/retention-policies': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-SEC-01. The session shop's retention period for every data class, in a fixed order; a class never set has retention_days null (no automatic deletion). Requires iam:shop_view. Sent with Cache-Control private, no-store and no ETag. */
    get: operations['listRetentionPolicies'];
    /** @description FEAT-SEC-01. Sets one data class's retention period for the session shop and writes an audit row when the value changes; an unchanged value (a class never set counts as null) writes nothing. Configuration only: nothing is deleted by this call. Requires iam:shop_config. A malformed or oversized body is reported (400/413) only after the 401 and 403 checks. */
    put: operations['setRetentionPolicy'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/cod-ledger': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-COD-01 A1. COD ledger of the session shop: one line per DELIVERED shipment carrying COD, comparing the expected COD with the COD the carrier reported on exact-matched statement rows. Newest delivery first. Requires reconciliation:run_review_audit; branch and warehouse scopes apply as for orders. Read-only; never cached (no ETag, never 304). A request body is ignored. A2 adds the bank leg of each line from confirmed bank allocations (bank_legs), the optional delivery period (from, to) and, with a period, totals per ledger state (summary). */
    get: operations['listCodLedger'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-dashboard': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-DASH-03 A1/A2. Audit summary of the session shop in one snapshot: statement data quality, shipment statuses, discrepancy findings by type and the four money levels (suspected, verified, carrier accepted, bank received), each reported separately and never summed. Requires reconciliation:run_review_audit or reconciliation:view_audit; findings, claims and shipments follow the order branch and warehouse scopes, findings and claims count only when their shipment belongs to the session shop, and data_quality is null for a scoped reader. A2 adds optional explicit period (from, to in Vietnam UTC+7 calendar days, max 92 days) and carrier_code filters; omitting all filters returns the unfiltered A1 summary unchanged. Read-only; never cached (no ETag, never 304). A request body is ignored. */
    get: operations['getAuditDashboard'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-dashboard/findings': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-DASH-03 A2. Paginated drill-down list of audit findings (D1–D7) for the session shop in one RepeatableRead snapshot, never collapsing multiple findings per waybill. Each item pairs the FEAT-AUD-07 rule and expected-vs-observed evidence with its shipment status, tenant- and waybill-verified statement row lineage, finding case (separate four money levels) and linked claims. Requires reconciliation:run_review_audit or reconciliation:view_audit; every finding is scoped by session merchant_id and its shipment's branch/warehouse scope. Read-only; never cached (no ETag, never 304). A request body is ignored. */
    get: operations['listAuditDashboardFindings'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-dashboard/findings/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-DASH-03 A2. Single-finding drill-down detail with statement lineage, finding case (four separate money levels), linked claims and sibling audit findings on the same waybill (never collapsing multiple findings). Requires reconciliation:run_review_audit or reconciliation:view_audit; foreign, missing, non-audit (R1_RETURN_GOODS), out-of-scope and malformed ids return the same 404 RESOURCE_NOT_FOUND. Takes no query parameters; a request body is ignored. Never cached (no ETag, never 304). */
    get: operations['getAuditDashboardFinding'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/{return_id}/custody': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-RET-05 A1. Chain of custody of one return record of the session shop: every handover and every read of this history, newest first, each sealed by a SHA-256 hash linking it to the event before it. Reading it appends the caller's own ACCESS event. Pages count only events with seq up to as_of_seq; without it the anchor is the caller's own new event, so page 1 shows it first. meta.as_of_seq names the anchor used: pass it back for the following pages so they do not shift while reads keep appending. Requires shipment:receive_return or audit:view; branch and warehouse scopes of the return's shipment apply as for orders. Never cached (no ETag, never 304). A request body is rejected with 400, after authorization. */
    get: operations['getReturnCustody'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/{return_id}/custody/handovers': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-RET-05 A1. Records that the return passes from its current holder (null before the first handover) to another staff member of the shop. The receiver must be an active user holding shipment:receive_return whose own scopes allow writing this return. Requires shipment:receive_return and write scope (warehouse and branch grants) on the return. One Idempotency-Key names one handover per shop forever: the same request replays it (200), another request with the key is 409 IDEMPOTENCY_CONFLICT. */
    post: operations['recordReturnHandover'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/cod-ledger/{shipment_id}/drill-down': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-REP-01 A1. Drill-down from one COD ledger line to its sources: the line exactly as listCodLedger shows it, the rule that produced its state with the rows it counted and left out, and every statement row of the session shop that matching linked to the shipment with its file evidence (statement, line number, file SHA-256). At most 200 source rows, oldest statement first; summary and rule counts always cover every linked row. Requires reconciliation:run_review_audit; branch and warehouse scopes apply as for orders. Read-only; never cached (no ETag, never 304). A request body is ignored. */
    get: operations['getCodLedgerDrillDown'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/cod-ledger/dashboard': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-DASH-04 A1/A2. Batch/COD dashboard of the session shop over DELIVERED shipments carrying COD whose delivery falls in the window: expected COD against carrier-reported COD (FEAT-COD-01 ledger states), per carrier and per carrier statement (batch), with the bank leg stated separately. The bank leg comes from each shipment's FEAT-COD-01 bank leg (confirmed bank allocations against its settlement batch's net, the caller's carrier account grants applied): a carrier report alone never counts as money received. Requires reconciliation:run_review_audit; branch and warehouse scopes apply as for orders. Read-only; never cached (no ETag, never 304). A request body is ignored. */
    get: operations['getCodDashboard'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-IMP-04 A2. Statement imports of one carrier account of the session shop, newest revision first, with their batch control totals and line counts. An unknown, foreign or out-of-scope account is 400 carrier_account_id NOT_FOUND. Every query parameter may appear at most once; an unknown or repeated parameter is 400. Requires reconciliation:import_settlement_bank and the carrier account scope. The request takes no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['listCarrierStatementImports'];
    put?: never;
    /** @description FEAT-IMP-04. Validates a carrier statement CSV (template v1) for one carrier account of the session shop and stages it with line lineage: raw payload, hash and row number per line, fee components and batch control totals in integer VND. Any blocking line issue or unmatched batch total makes the whole import BLOCKED; nothing is promoted to settlement data. The same file for the same account returns the stored import with 200. Requires reconciliation:import_settlement_bank. */
    post: operations['importCarrierStatement'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{id}/late-delivery-findings': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-AUD-06 A1. For every line of a STAGED statement import, finds the shipment matched on the import's carrier account and waybill and measures its tracked transit time, from the first IN_TRANSIT event to the first DELIVERED event, against the reference_hours the caller gives. Longer than the reference is a late-delivery candidate (LATE_SUSPECTED, BR-AUD-05): always evidence_level SUSPECTED, never verified, because no approved delivery policy or delay-cause evidence exists yet, and it carries no money. A shipment that is not DELIVERED is NOT_DELIVERED; missing or contradictory tracking is UNVERIFIABLE. Each line gets one stored, immutable result per reference; the first request for a reference runs the check (201) and later requests with the same reference return the stored results (200). Requires reconciliation:run_review_audit and the order read scope over every matched shipment (403 otherwise). Foreign, missing, malformed and out-of-account-scope ids return the same 404; a BLOCKED import returns 409 IMPORT_NOT_STAGED. reference_hours is required, given once, and no other query parameter or body is accepted (400). Responses are Cache-Control private, no-store and carry no ETag. */
    post: operations['checkCarrierStatementLateDelivery'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{id}/cod-findings': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-AUD-02 A2. Every stored COD result of one checked STAGED statement import, in row order, one per line: MATCHED, COD_SHORT, COD_OVER, NO_SHIPMENT or UNVERIFIABLE. outcome filters on one of them. The expected COD, difference and suspected amount are present only on a compared outcome (MATCHED, COD_SHORT, COD_OVER) and null otherwise; a stored compared result whose status or arithmetic does not hold is listed as UNVERIFIABLE without amounts and never under a COD filter, so a filtered page can hold fewer items than limit. Requires reconciliation:run_review_audit, the carrier account scope and the order read scope over every stored shipment of the import (403 otherwise, as on the check's replay). Foreign, missing, malformed and out-of-account-scope ids return the same 404; a BLOCKED import returns 409 IMPORT_NOT_STAGED and an import never checked 409 COD_CHECK_NOT_RUN. Every query parameter may appear at most once; an unknown or repeated parameter is 400. The request takes no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['listCarrierStatementCodFindings'];
    put?: never;
    /** @description FEAT-AUD-02 A1. Compares the COD the carrier reported on every line of a STAGED statement import with the expected source COD of the shipment matched on the import's carrier account and waybill: the shipment COD when DELIVERED, zero when RETURNED or CANCELLED, otherwise UNVERIFIABLE. Each line gets one stored, immutable result; the first request runs the check (201) and later requests return the stored results (200). Requires reconciliation:run_review_audit and the order read scope over every matched shipment (403 otherwise). Foreign, missing, malformed and out-of-account-scope ids return the same 404; a BLOCKED import returns 409 IMPORT_NOT_STAGED. The request takes no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    post: operations['checkCarrierStatementCod'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/claims/{id}/tracking-events': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-CLM-04 A2. A claim's tracking timeline: its current status, carrier reference, the requested, carrier-accepted and received amounts (kept separate), its recorded steps oldest first (at most 200, events_truncated when more exist), whole days since the submission and since the last carrier response, and the accepted-but-unpaid state with its aging tier from the governed age-escalation configuration (null when the claim is not accepted-but-unpaid). Requires claim:verify_submit and the same scope as recordClaimTrackingEvent; malformed, unknown, foreign and out-of-scope ids return the same 404. Takes no query parameter and no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['getClaimTracking'];
    put?: never;
    /** @description FEAT-CLM-04 A1. Records one follow-up step on a submitted claim. CARRIER_REFERENCE stores the carrier's ticket on a SUBMITTED claim without one (SUBMITTED -> IN_REVIEW). CARRIER_RESPONSE records the carrier's outcome on a SUBMITTED or IN_REVIEW claim that has a ticket: ACCEPTED_FULL (accepted total = requested amount) or ACCEPTED_PARTIAL with accepted_amount, an integer VND total below the requested amount (-> ACCEPTED), or REJECTED (-> REJECTED). SUPPLEMENT re-files a REJECTED claim or one accepted below its requested amount (-> SUBMITTED). The carrier-accepted total never decreases (409 CLAIM_ACCEPTANCE_DECREASE). Requires claim:verify_submit and a warehouse or branch grant on the claim's shipment and on any branch or warehouse the claim names. The same Idempotency-Key with the same command on the same claim replays the recorded step (meta.replayed true); with anything else it is 409 IDEMPOTENCY_CONFLICT. Other 409 codes: INVALID_STATE_TRANSITION, CLAIM_REFERENCE_ALREADY_SET, CLAIM_REFERENCE_REQUIRED, CLAIM_INCOMPLETE and CONFLICT (retryable). Nothing is sent to a carrier. */
    post: operations['recordClaimTrackingEvent'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{import_id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-IMP-04 A2. One statement import with its batches and the issues of its first 100 lines that have any, as the upload answered it. Malformed, unknown, foreign and out-of-account-scope ids return the same 404. Takes no query parameter. Every query parameter may appear at most once; an unknown or repeated parameter is 400. Requires reconciliation:import_settlement_bank and the carrier account scope. The request takes no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['getCarrierStatementImport'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{import_id}/lines': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-IMP-04 A2. Stored lines of one statement import in row order, with normalized values in integer VND, the raw cells, the raw hash and every issue of the line. Filters combine with AND: line status, exact batch reference, and an issue code the line carries. Malformed, unknown, foreign and out-of-account-scope ids return the same 404. Every query parameter may appear at most once; an unknown or repeated parameter is 400. Requires reconciliation:import_settlement_bank and the carrier account scope. The request takes no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['listCarrierStatementImportLines'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{import_id}/duplicate-deductions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-AUD-05. The deduction ledger of one carrier statement import of the session shop and its abnormal repetitions: a fee component charged (amount above 0) to the same waybill on more than one usable line (not ERROR, with a waybill). The first line in row order is the expected charge, every later one a suspected repeat (never a verdict). Each finding keeps its line lineage (line id, row, batch, report date, amount, raw hash). Read-only, no request body. An unknown id, another shop's import and an import of a carrier account outside the caller's scope are the same 404. Requires reconciliation:run_review_audit. */
    get: operations['getCarrierStatementDuplicateDeductions'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statement-lines/{line_id}/matches': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-MAT-03. Manually links one carrier statement line of the session shop to one shipment of the same shop and carrier account, with a required reason, and writes one audit row. Only lines of a STAGED import without a blocking issue can be linked (409 LINE_NOT_MATCHABLE); a line holds at most one active link (409 LINE_ALREADY_LINKED for another shipment, 200 replay for the same shipment). A missing, foreign or out-of-scope line is 404; a shipment that is missing, foreign, of another carrier account or outside the caller's branch/warehouse scope is 400 shipment_id NOT_FOUND. Requires reconciliation:run_review_audit. */
    post: operations['linkStatementLine'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statement-line-matches/{match_id}/unlink': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-MAT-03. Ends a manual link with a required reason and writes one audit row; the match is kept as history with who, when and why. Unlinking an already unlinked match returns the stored unlink. A missing, foreign or out-of-scope match is 404. Requires reconciliation:run_review_audit. */
    post: operations['unlinkStatementLineMatch'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{import_id}/match-queue': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-MAT-03 A2. The manual match queue of one STAGED carrier statement import, in row order. Only VALID and WARNING lines are listed. state=OPEN (default) lists the lines whose automatic waybill result is not MATCHED (NO_MATCH, AMBIGUOUS or not run) and that hold no active manual link; state=LINKED lists the lines holding an active manual link. Each item carries the automatic result and the active link; the linked shipment id is null when the shipment is outside the caller's order read scope. A BLOCKED import is 409 IMPORT_NOT_STAGED. Malformed, unknown, foreign and out-of-account-scope ids return the same 404. Every query parameter may appear at most once; an unknown or repeated parameter is 400. Requires reconciliation:run_review_audit and the carrier account scope. The request takes no body (400, answered after 401/403). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['listManualMatchQueue'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{import_id}/waybill-processing-statuses': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-MAT-04 A2. One processing status per distinct normalized waybill of one carrier statement import, in the order of each waybill's first row, derived only from the statement's stored snapshot: its waybill match results and its active manual links. On a STAGED import a line's shipment is its active manual link, else its MATCHED automatic result; a line still AMBIGUOUS without a link, or lines naming two or more shipments, make the waybill AMBIGUOUS; exactly one shipment is MATCHED; none is CARRIER_ONLY. Every waybill of a BLOCKED import is DATA_INCOMPLETE (lines without a waybill are not listed). SOURCE_ONLY never appears here. A STAGED import whose lines were never matched is 409 WAYBILL_MATCH_NOT_RUN. A MATCHED item names its shipment only when the shipment is inside the caller's order read scope. Malformed, unknown, foreign and out-of-account-scope ids return the same 404. Every query parameter may appear at most once; an unknown or repeated parameter is 400. Requires reconciliation:run_review_audit and the carrier account scope. The request takes no body (400, answered after 401/403). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['listStatementWaybillProcessingStatuses'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{id}/validation': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Read the staging validation report of one carrier statement import
     * @description FEAT-IMP-02 A1, read-only. Requires reconciliation:import_settlement_bank; the session, grant and carrier account scope are re-read in one snapshot. Foreign, missing, out-of-scope and malformed ids return the same 404. Blocking and non-blocking (warning) issues are counted apart and grouped by field and code with their first row numbers; every stored line is accounted for against the counts recorded at import, and blank records skipped between data lines are counted. promotable is true only for a STAGED import with no blocking reason. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR.
     */
    get: operations['getCarrierStatementValidation'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{id}/validation/issues': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Page the issue lines of one carrier statement import's validation report
     * @description FEAT-IMP-02 A2, read-only. The stored lines that carry at least one issue, in row order, each with its row number, status and only the issues that match every given filter (severity, field and code combine with AND on the same issue). No stored value or raw cell is returned. Every query parameter may appear at most once; an unknown or repeated parameter or a value outside its set is 400. Requires reconciliation:import_settlement_bank; the session, grant and carrier account scope are re-read in one snapshot. Foreign, missing, out-of-scope and malformed ids return the same 404. A line on the page whose stored issues are not what the import writes is 500, never a partial page. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR.
     */
    get: operations['listCarrierStatementValidationIssues'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{id}/weight-findings': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-AUD-04 A1. Compares the weight the carrier charged on every line of a STAGED statement import with the weight the shop declared on the shipment matched on the import's carrier account and waybill. Carrier weight above the declared weight is a suspected weight finding (WEIGHT_SUSPECTED, BR-AUD-04) that carries no money: the fee check prices the line at the carrier weight on its own. A missing carrier weight or declared weight makes the line UNVERIFIABLE. Each line gets one stored, immutable result; the first request runs the check (201) and later requests return the stored results (200). Requires reconciliation:run_review_audit and the order read scope over every matched shipment (403 otherwise). Foreign, missing, malformed and out-of-account-scope ids return the same 404; a BLOCKED import returns 409 IMPORT_NOT_STAGED. The request takes no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    post: operations['checkCarrierStatementWeight'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{id}/promotion': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-IMP-04 A3. Promotes a STAGED carrier statement import into settlement batches and lines of an OPEN audit period of the same carrier account: one batch per batch reference with the control amount COD minus fees in integer VND, and one settlement line per statement line with its import and row lineage. A batch reference already promoted from an older revision is superseded (its lines replaced, its amount updated and its bank status recomputed from the stored bank total). The raw source file (FEAT-IMP-01) with the same SHA-256 is linked when held. The first request promotes (201); the same import with the same period returns the stored result (200). Requires reconciliation:import_settlement_bank and the carrier account and warehouse grants over the import's account; foreign, missing, malformed and out-of-grant ids return the same 404, and a foreign, unknown or other-account period is 400 period_id NOT_FOUND. 409 IMPORT_NOT_STAGED, PERIOD_CLOSED, ALREADY_PROMOTED, REVISION_SUPERSEDED, BATCH_EXISTS, BATCH_IN_OTHER_PERIOD and BATCH_NET_NEGATIVE write nothing. Responses are Cache-Control private, no-store and carry no ETag. */
    post: operations['promoteCarrierStatementImport'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/imports/{id}/waybill-matches': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-MAT-01 C1. The stored waybill match results (matchCarrierStatementWaybills) of one STAGED statement import, one per line in row order, one page at a time. Each item carries the normalized waybill, the rule, the status, the reason and the matched shipment id; the shipment id is null with shipment_in_scope false when the matched shipment is outside the caller's order read scope. An import not matched yet is an empty page. Nothing is decided or written. A BLOCKED import is 409 IMPORT_NOT_STAGED. Malformed, unknown, foreign and out-of-account-scope ids return the same 404. Every query parameter may appear at most once; an unknown or repeated parameter is 400. Requires reconciliation:run_review_audit and the carrier account scope. The request takes no body (400, answered after 401/403). Responses are Cache-Control private, no-store and carry no ETag. */
    get: operations['listCarrierStatementWaybillMatches'];
    put?: never;
    /** @description FEAT-MAT-01 A2. Applies the primary exact waybill rule (normalization version 1, the same rule as matchWaybill) to every line of a STAGED statement import, against the shipments of the import's own carrier account in the session shop. Each line gets one stored, immutable result: MATCHED with one shipment, NO_MATCH (reason NO_CANDIDATE) or AMBIGUOUS (reason AMBIGUOUS_CANDIDATES, two or more shipments or more than 20 candidates), with rule PRIMARY_EXACT and the normalization version. The first request runs the match (201) and later requests return the stored counts (200). Requires reconciliation:run_review_audit and the order read scope over every matched shipment (403 otherwise, nothing stored). Foreign, missing, malformed and out-of-account-scope ids return the same 404; a BLOCKED import returns 409 IMPORT_NOT_STAGED; a lost concurrent first run is retried, then 409 CONFLICT. The request takes no body (400). Responses are Cache-Control private, no-store and carry no ETag. */
    post: operations['matchCarrierStatementWaybills'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/claims': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-CLP-01. Claim policy versions of the session shop, newest version first within each carrier and claim category. Requires reconciliation:view_contract_rates. */
    get: operations['listClaimPolicies'];
    put?: never;
    /** @description FEAT-CLP-01. Records the next DRAFT version for the carrier and claim category with its source, trigger event, deadline and evidence checklist. A draft is never used to compute a claim deadline. Requires reconciliation:author_rate_policy. */
    post: operations['createClaimPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/claims/effective': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-CLP-01 A3. The session shop's APPROVED claim policy version for the carrier and claim category whose inclusive effective range holds the local day `on` (default today in Asia/Ho_Chi_Minh). Drafts, versions under review and rejected versions never count. None is 422 RULE_NOT_APPROVED; two approved versions on one day are 409 CONFLICT. Unknown or repeated query keys are 400. Read-only. Requires reconciliation:view_contract_rates. */
    get: operations['getEffectiveClaimPolicy'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/claims/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-CLP-01. One version of the session shop; a foreign or unknown id is 404. */
    get: operations['getClaimPolicy'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/claims/deadline': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-CLM-01. The claim deadline for a trigger event, from the session shop's APPROVED claim policy version whose inclusive effective range holds the trigger's local day. Days are Asia/Ho_Chi_Minh calendar days: the trigger day is day 0 and the claim may be filed until the end of local day deadline_days. Draft or unreviewed versions are never used (422 RULE_NOT_APPROVED); a policy counted from another event refuses the trigger (400 TRIGGER_EVENT_MISMATCH on trigger_event); two approved versions on one day are 409 CONFLICT. Unknown or repeated query keys and any request body are 400. Requires claim:verify_submit. */
    get: operations['getClaimDeadline'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/claims/{id}/deadline': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-CLM-01 A2. Records a DRAFT claim's deadline from the session shop's APPROVED claim policy versions for the shipment's carrier and the claim's type. Each version counts from its own trigger event, whose instant is read from the shop's records (first IN_TRANSIT or DELIVERED tracking event, the return record's receipt, or the first carrier statement import naming the waybill); the version whose inclusive range holds that local day is used. The claim stores deadline_at with the policy version, trigger event and instant; an unchanged result writes nothing (meta.changed false). expired is judged at evaluated_at, the real time after the locks; an expired deadline is still stored and submitClaim then refuses the claim. Requires claim:verify_submit and a warehouse or branch grant on the claim's shipment and on any branch or warehouse the claim names. No request body (400 NOT_ALLOWED after 401/403). 404 for an unknown, other-shop or out-of-scope claim; 409 INVALID_STATE_TRANSITION (not DRAFT), CLAIM_TRIGGER_NOT_RECORDED (no approved version's event is recorded yet) or CONFLICT (two versions qualify); 422 RULE_NOT_APPROVED. */
    post: operations['recordClaimDeadline'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/rates/versions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-RATE-02 A1. Records the next DRAFT rate version for a carrier account and service: zones with ascending weight brackets in whole VND, an optional extra step above the last bracket, weight rounding, volumetric divisor and VAT basis. Every number must be an integer literal and no key may repeat. A draft never decides that a carrier charge is wrong (BR-RATE-01). Requires reconciliation:author_rate_policy; a carrier account outside the session shop or the caller's carrier account grants is 404. */
    post: operations['createRateVersion'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/rates/versions/effective': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-RATE-04 A1. The APPROVED rate version of a carrier account and service that covers one calendar date (effective_from and effective_to inclusive, a null effective_to open-ended). Give exactly one date basis: `date`, the calendar date itself, or `at`, an RFC 3339 instant whose calendar date in Vietnam (UTC+07:00) is used. Drafts, pending and rejected versions are never effective; approved versions of one account and service never overlap, so at most one covers a date. No covering version is 200 with coverage UNCOVERED and version null (data-incomplete, BR-RATE-02), not an error. Requires reconciliation:view_contract_rates; an unknown parameter is reported on `query`; a carrier account outside the session shop or the caller's carrier account grants is 404. A body sent with the read is drained, never parsed. */
    get: operations['getEffectiveRateVersion'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/rates/versions/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-RATE-02 A1. One rate version of the session shop inside the caller's carrier account grants; a foreign, out-of-grant, unknown or malformed id is the same 404. Requires reconciliation:view_contract_rates. A body sent with the read is drained, never parsed. */
    get: operations['getRateVersion'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/rates/versions/{id}/submit': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-RATE-03 A1. Submits a DRAFT rate version for review (DRAFT -> PENDING_REVIEW). Requires reconciliation:author_rate_policy. Accepts no body or {}. A version outside the session shop or the caller's carrier account grants, or a malformed id, is 404; a version in another status is 409 INVALID_STATE_TRANSITION. */
    post: operations['submitRateVersion'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/rates/versions/{id}/approve': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-RATE-03 A1. Approves a PENDING_REVIEW rate version (PENDING_REVIEW -> APPROVED). Requires reconciliation:approve_rate_policy held by a reviewer who is neither created_by nor submitted_by, else 403 SELF_REVIEW_FORBIDDEN. Accepts no body or {}. Effective-range coverage is checked by effective selection (FEAT-RATE-04), not here. A version outside the session shop or the caller's carrier account grants, or a malformed id, is 404; a version in another status is 409 INVALID_STATE_TRANSITION. FEAT-RATE-03 A2 (D9): the service_code must be an active service of the carrier account's carrier in the live carrier service catalog revision (exact code), else 409 SERVICE_NOT_IN_CATALOG and the version stays PENDING_REVIEW. FEAT-RATE-05 A2: after the catalog check every stored test example is re-run on the version; if any fails the answer is 409 RATE_EXAMPLES_FAILED with one fields entry per failing example (field examples, code EXPECTATION_MISMATCH, message the example id) and nothing is written. A version without examples is approved as before. */
    post: operations['approveRateVersion'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/rates/versions/{id}/reject': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-RATE-03 A1. Rejects a PENDING_REVIEW rate version with a reason (PENDING_REVIEW -> REJECTED). Requires reconciliation:approve_rate_policy held by a reviewer who is neither created_by nor submitted_by, else 403 SELF_REVIEW_FORBIDDEN. The reason is stored as review_note and never written to the audit log. A version outside the session shop or the caller's carrier account grants, or a malformed id, is 404; a version in another status is 409 INVALID_STATE_TRANSITION. */
    post: operations['rejectRateVersion'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/rates/versions/{id}/simulation': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-RATE-05 A1. Prices one worked example (zone, actual weight, optional box size) on one rate version of the session shop inside the caller's carrier account grants and returns every intermediate step together with the full version used, so the answer can be recomputed by hand. Exact integer arithmetic; nothing is written. A simulation never decides that a carrier charge is wrong (BR-RATE-01). Requires reconciliation:view_contract_rates. A foreign, out-of-grant, unknown or malformed id is the same 404 and is checked before the query; an unknown, repeated or non-decimal query value is 400. A body sent with the read is drained, never parsed. */
    get: operations['simulateRateVersion'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/rates/versions/{id}/examples': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-RATE-05 A2. Every test example of one rate version, oldest first, each re-run now on the version's terms with passed true when the result is CALCULATED with exactly the expected total, or DATA_INCOMPLETE when no total was expected. Requires reconciliation:view_contract_rates; same access and same 404 as the version read. Nothing is written. */
    get: operations['listRateTestExamples'];
    put?: never;
    /** @description FEAT-RATE-05 A2. Stores one named test example (a parcel and its expected total, or null when the parcel must not be priced) on a DRAFT rate version and returns it with its result on the current terms. Requires reconciliation:author_rate_policy. The version is found before the body is read: a foreign, out-of-grant, unknown or malformed id is 404. A version that is not DRAFT is 409 INVALID_STATE_TRANSITION, a name already used on the version 409 DUPLICATE_EXAMPLE_NAME, a 51st example 409 EXAMPLE_LIMIT_REACHED. The name never enters the audit log. */
    post: operations['createRateTestExample'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement-thresholds': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-SET-02. Minimum remittance threshold versions of the session shop's carrier accounts inside the caller's carrier-account grants, newest version first within each carrier account. Requires reconciliation:view_contract_rates. A request body is 400. */
    get: operations['listSettlementThresholds'];
    put?: never;
    /** @description FEAT-SET-02. Records the next DRAFT minimum remittance threshold version for a carrier account of the session shop. The threshold applies to the account's batch total plus its opening carry-forward, never to one waybill. The account must be inside the caller's carrier-account grants; a foreign, unknown or out-of-grant account is 400. Requires reconciliation:author_rate_policy. Malformed JSON, a repeated key or a number literal with a fraction or exponent is 400, a body over 8 KiB is 413 and another media type, charset or content encoding is 415, each in the canonical envelope. */
    post: operations['createSettlementThreshold'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement-thresholds/{id}/approve': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-SET-02 A2. Approves a DRAFT minimum remittance threshold version (DRAFT -> APPROVED). Requires reconciliation:approve_rate_policy by a user other than the author (403 SELF_REVIEW_FORBIDDEN). Another status is 409 INVALID_STATE_TRANSITION; an APPROVED version of the same carrier account with the same effective_from is 409 EFFECTIVE_DATE_TAKEN. A foreign, unknown, out-of-grant, malformed or undecodable id is 404. Takes no body or {}; any other body is 400, over 8 KiB 413, another media type 415. Deadlocks are retried, then 503 (retryable). */
    post: operations['approveSettlementThreshold'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement-thresholds/opening-carry': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description Recovers the current opening carry ID for one carrier account after a lost draft or replacement response. Requires reconciliation:author_rate_policy or reconciliation:approve_rate_policy and access to the carrier account. The response contains the ID and status. The saved evidence is available separately to the checker. A missing record or unknown, foreign or out-of-grant account returns 404. Unknown or repeated parameters or a request body return 400. */
    get: operations['getCurrentSettlementOpeningCarry'];
    put?: never;
    /** @description Records the opening carry and source reference for the account's first scheduled cutoff. Requires reconciliation:author_rate_policy and a carrier-account grant. PRIOR_CARRIER_CLOSE or an omitted source kind requires an explicit amount. CARRIER_NEW_ACCOUNT_CONFIRMATION accepts omitted or explicit zero VND and requires a reference to provider-issued evidence of no prior balance for this account and first cutoff. A distinct checker reviews the saved evidence before the draft becomes effective. To correct the current unapproved draft for the account, submit the full evidence with its supersedes_draft_id. This retires the old ID and returns a fresh draft ID for review. An approved record cannot be replaced. */
    post: operations['draftSettlementOpeningCarry'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement-thresholds/opening-carry/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description Reads the saved opening carry amount, source kind and source reference by draft ID before approval. Requires reconciliation:approve_rate_policy in the session tenant and access to the carrier account. A foreign, out-of-grant, unknown or malformed id returns 404. The response is private and no-store. */
    get: operations['getSettlementOpeningCarry'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement-thresholds/opening-carry/{id}/approve': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description Approves a draft under reconciliation:approve_rate_policy and a carrier-account grant. The record becomes immutable. The author receives 403 SELF_REVIEW_FORBIDDEN. A foreign, out-of-grant or unknown id returns 404. Omit the body or submit an empty object. */
    post: operations['approveSettlementOpeningCarry'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/settlement-thresholds/effective': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-SET-02 A2. The threshold version in effect for one carrier account on one date: the APPROVED version with the greatest effective_from on or before `on`, or null. Drafts are never effective. An account outside the session shop or the caller's carrier-account grants is null, like an account without an approved threshold. Requires reconciliation:view_contract_rates. A request body is 400. */
    get: operations['getEffectiveSettlementThreshold'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipping-options/recommendation-weights': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-SEL-02. The session shop's current recommendation weight profile, or the default profile (version 0, source DEFAULT) when the shop has not saved one. Requires shipment:quote_carrier. A request body is rejected. Sent with Cache-Control private, no-store and no ETag. */
    get: operations['getRecommendationWeights'];
    put?: never;
    /** @description FEAT-SEL-02. Saves the next version of the shop's recommendation weights. Applies only when expected_version equals the current version (0 before the first save); otherwise 409 CONFLICT and nothing is written. Requires iam:shop_config. */
    post: operations['saveRecommendationWeights'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/shipping-options/routing-policy': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-SEL-03 A2. The session shop's current auto-routing policy, or the default (version 0, source DEFAULT, disabled, BALANCED) when the shop has not saved one. Requires shipment:quote_carrier. A request body is rejected. Sent with Cache-Control private, no-store and no ETag. */
    get: operations['getRoutingPolicy'];
    put?: never;
    /** @description FEAT-SEL-03 A2. Saves the next version of the shop's auto-routing policy (enable or disable it, choose its strategy). Applies only when expected_version equals the current version (0 before the first save); otherwise 409 CONFLICT and nothing is written. Requires iam:shop_config (Owner, ops manager). Each save writes an audit row. */
    post: operations['saveRoutingPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/claims/{id}/submit': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-CLP-01 A2. Submits a DRAFT claim policy version for review (DRAFT -> PENDING_REVIEW). Requires reconciliation:author_rate_policy. Accepts an empty body or {}. */
    post: operations['submitClaimPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/claims/{id}/approve': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-CLP-01 A2. Approves a PENDING_REVIEW claim policy version (PENDING_REVIEW -> APPROVED). Requires reconciliation:approve_rate_policy by a reviewer different from created_by and submitted_by, with no effective-range overlap against existing APPROVED versions for the same carrier and claim category. Accepts an empty body or {}. */
    post: operations['approveClaimPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/policies/claims/{id}/reject': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-CLP-01 A2. Rejects a PENDING_REVIEW claim policy version with a required reason (PENDING_REVIEW -> REJECTED). Requires reconciliation:approve_rate_policy by a reviewer different from created_by and submitted_by. */
    post: operations['rejectClaimPolicy'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/claims/{id}/submit': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-CLM-03 A1. Confirm-first submission of a DRAFT claim (DRAFT -> SUBMITTED). Requires claim:verify_submit and a warehouse or branch grant on the claim's shipment and on any branch or warehouse the claim names (tenant-wide search does not grant a write). The body must be exactly {"confirm": true}. No carrier adapter is wired, so the carrier step is recorded as MANUAL_REQUIRED and nothing is sent to the carrier. The same Idempotency-Key for the same claim replays the recorded submission (meta.replayed true); for another claim it is 409 IDEMPOTENCY_CONFLICT. A claim is submitted at most once: another key gives 409 CLAIM_ALREADY_SUBMITTED. A claim that is not DRAFT, past its deadline or without a requested amount gives 409 INVALID_STATE_TRANSITION, CLAIM_DEADLINE_PASSED or CLAIM_INCOMPLETE. A2: the claim's evidence checklist (getClaimEvidence) must then be COMPLETE for the submitter: verdict UNKNOWN gives 409 CLAIM_POLICY_NOT_APPROVED with field policy (the completeness reason) and INCOMPLETE gives 409 CLAIM_EVIDENCE_INCOMPLETE with one field evidence per missing code. A replay is never re-checked. Automatic submission is not offered. */
    post: operations['submitClaim'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/issue-lookup': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Find the return of one waybill for its issue cases (FEAT-RET-06 B2)
     * @description Read-only. Returns the session shop's return record for the shipment whose waybill is exactly `waybill` (matched upper-case), so the issue step can list and open its cases. Requires shipment:receive_return or iam:shop_config (403 first), then the query: exactly one `waybill` of visible ASCII, at most 128 characters; a missing, repeated, unknown or malformed key is 400 VALIDATION_ERROR naming the field, never the value. An unknown or other-shop waybill, or a shipment without a return record, is one 404 RETURN_NOT_FOUND. The found return must be inside the caller's warehouse or branch scope (403 SCOPE_FORBIDDEN). Nothing is written. Responses are private, no-store.
     */
    get: operations['lookupReturnForIssue'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/{return_id}/issue-cases': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List a return's issue cases (FEAT-RET-06)
     * @description The return's issue cases, oldest first, each with its R1_RETURN_GOODS discrepancy and the metadata of its evidence snapshot. Evidence is limited to the attachments inside the caller's warehouse and branch scope (BR-COM06-05), so a case's evidence list may be empty. At most three cases (one per issue type), so no pagination. Requires shipment:receive_return or iam:shop_config and the return's warehouse or branch scope. Unknown, malformed or other-shop return ids give 404 RETURN_NOT_FOUND.
     */
    get: operations['listReturnIssueCases'];
    put?: never;
    /**
     * Open a return issue case (FEAT-RET-06)
     * @description Records missing, wrong or damaged goods found on a received return. The case opens one discrepancy (type R1_RETURN_GOODS, amount 0) and snapshots the ids of the return's stored evidence attachments; the server fixes the waybill, actor, time and evidence. One case per return and issue type: a repeat returns the stored case with 200, showing only the evidence ids inside the caller's scope (possibly none). Requires shipment:receive_return or iam:shop_config and the return's warehouse or branch scope. Unknown, malformed or other-shop return ids give 404 RETURN_NOT_FOUND. 409 codes are RETURN_NOT_RECEIVED, WAYBILL_MISSING, EVIDENCE_REQUIRED and ISSUE_CASE_CONFLICT.
     */
    post: operations['openReturnIssueCase'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/{return_id}/issue-cases/{case_id}': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Show one return issue case (FEAT-RET-06)
     * @description One issue case of the return with its discrepancy and in-scope evidence metadata, as in listReturnIssueCases. Same permission and scope checks. A malformed or unknown case id, or one of another return or shop, gives 404 ISSUE_CASE_NOT_FOUND.
     */
    get: operations['getReturnIssueCase'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/attachments/upload': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Upload attachment (FEAT-COM-06)
     * @description Upload one PNG, JPEG or WebP image as evidence for a return, claim or carrier statement in the current merchant and actor scope. A statement can also accept a UTF-8 .csv file or a bounded .xlsx workbook with supported literal worksheet data. RETURN requires shipment:receive_return or iam:shop_config, accepts a return UUID or tracking code, and also accepts a passive PDF with a .pdf file name. CLAIM requires claim:verify_submit, accepts a claim UUID only, and enforces FEAT-RBAC-02 write scope on both the claim's shipment and any branch or warehouse the claim names. STATEMENT requires reconciliation:import_settlement_bank, accepts a carrier statement UUID and derives branch and warehouse from the statement and its account. search:tenant_wide never grants a write. The extension must match the media type and the bytes must pass the format's content gate. Other media types return INVALID_FILE_TYPE.
     */
    post: operations['uploadAttachment'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/attachments': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List return evidence in the current merchant and actor scope (FEAT-COM-06)
     * @description Rows linked to a warehouse or branch outside the actor's current scopes are omitted. Empty scopes return an empty list.
     */
    get: operations['listAttachments'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/attachments/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /** Read attachment metadata (FEAT-COM-06) */
    get: operations['getAttachment'];
    put?: never;
    post?: never;
    /** Confirm deletion of one private return attachment */
    delete: operations['deleteAttachment'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/attachments/bulk-delete': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** Confirm sequential bulk deletion of private return attachments */
    post: operations['bulkDeleteAttachments'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/attachments/{id}/quarantine': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    get?: never;
    put?: never;
    /**
     * Confirm quarantine of private return evidence
     * @description Requires iam:shop_config and return-evidence access at both linked locations. Keeps the object private and blocks downloads.
     */
    post: operations['quarantineReturnAttachment'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/attachments/{id}/download': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /**
     * Download private attachment content (FEAT-COM-06)
     * @description The API reads the private object, verifies its stored SHA-256 and records ATTACHMENT_ACCESSED before sending bytes. Objects are never public.
     */
    get: operations['downloadAttachment'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/claims/{claim_id}/attachments': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Canonical UUID of the claim parent in the current merchant and actor location scopes. */
        claim_id: string;
      };
      cookie?: never;
    };
    /**
     * List scoped claim attachments (FEAT-COM-06)
     * @description Lists active CLAIM attachments linked to the named canonical claim UUID. Requires a live merchant session, live tenant-pinned claim:verify_submit, the current claim and its shipment in the session tenant and actor warehouse/branch scopes, and filters stored rows by current location grants in SQL before count and pagination. search:tenant_wide never bypasses claim or attachment location grants. Responses are private, no-store.
     */
    get: operations['listClaimAttachments'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/claims/{claim_id}/attachments/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Canonical UUID of the claim parent in the current merchant and actor location scopes. */
        claim_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /**
     * Read scoped claim attachment metadata (FEAT-COM-06)
     * @description Returns metadata for one active CLAIM attachment linked to the named claim UUID. Enforces the same live merchant session, tenant-pinned claim:verify_submit, parent claim/shipment scope and stored row location scope checks as downloadClaimAttachment without writing an access audit or reading storage. Responses are private, no-store.
     */
    get: operations['getClaimAttachment'];
    put?: never;
    post?: never;
    /** Confirm deletion of one private attachment on its claim */
    delete: operations['deleteClaimAttachment'];
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/claims/{claim_id}/attachments/{id}/download': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Canonical UUID of the claim parent in the current merchant and actor location scopes. */
        claim_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /**
     * Download scoped private claim attachment content (FEAT-COM-06)
     * @description Authorizes live merchant session, live tenant-pinned claim:verify_submit, current claim and shipment location scopes, and stored attachment row scope before verifying object ownership, clearance status, bounded private bytes and stored SHA-256, then writes ATTACHMENT_ACCESSED before releasing bytes. search:tenant_wide never bypasses location grants. Objects are never public.
     */
    get: operations['downloadClaimAttachment'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/{statement_id}/attachments': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        statement_id: string;
      };
      cookie?: never;
    };
    /**
     * List private attachments for a scoped carrier statement (FEAT-COM-06)
     * @description Requires a live shop session, reconciliation import permission, carrier account access and the statement's assigned branch and warehouse. Filters active attachments for this statement and its current locations before paginating. Responses are private, no-store.
     */
    get: operations['listStatementAttachments'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/{statement_id}/attachments/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        statement_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /**
     * Read scoped carrier statement attachment metadata (FEAT-COM-06)
     * @description Uses the same live session, carrier account and location scope as listStatementAttachments.
     */
    get: operations['getStatementAttachment'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-statements/{statement_id}/attachments/{id}/download': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        statement_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /**
     * Download verified private carrier statement evidence (FEAT-COM-06)
     * @description Uses the same scope as getStatementAttachment. Checks storage ownership, clearance, byte size and SHA-256, then writes an access audit before returning the original bytes.
     */
    get: operations['downloadStatementAttachment'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/findings/{finding_id}/attachments': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        finding_id: string;
      };
      cookie?: never;
    };
    /**
     * List private attachments for a scoped discrepancy finding (FEAT-COM-06)
     * @description Requires a live shop session, live reconciliation:run_review_audit and claim:verify_submit grants, and the finding and shipment warehouse and branch scopes (search:tenant_wide never bypasses location grants). Filters active DISCREPANCY attachments matching the finding's current canonical locations before paginating. Foreign, missing or out-of-scope findings return 404 RESOURCE_NOT_FOUND. Responses are private, no-store.
     */
    get: operations['listFindingAttachments'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/findings/{finding_id}/attachments/{id}': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        finding_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /**
     * Read scoped discrepancy finding attachment metadata (FEAT-COM-06)
     * @description Uses the same live session, audit and case-write permissions, and finding plus shipment location scope as listFindingAttachments without reading storage or writing an access audit.
     */
    get: operations['getFindingAttachment'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/findings/{finding_id}/attachments/{id}/download': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        finding_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    /**
     * Download verified private discrepancy finding evidence (FEAT-COM-06)
     * @description Uses the same scope as getFindingAttachment. Checks private storage ownership, clearance, byte size and SHA-256, then writes ATTACHMENT_ACCESSED before returning the original bytes.
     */
    get: operations['downloadFindingAttachment'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/returns/{return_id}/direct-evidence': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List a return's direct evidence (FEAT-RET-04)
     * @description The return's captured evidence in capture order, possibly none, with the capture fields only (no file name or storage location). Same permission and scope checks as captureReturnDirectEvidence; evidence whose attachment is outside the caller's warehouse or branch grants, or deleted, is omitted. Each read writes one access audit row before the data is returned; when that row cannot be written the answer is 503 SERVICE_UNAVAILABLE. Unknown, malformed or other-shop return ids give 404 RETURN_NOT_FOUND.
     */
    get: operations['listReturnDirectEvidence'];
    put?: never;
    /**
     * Capture direct return evidence (FEAT-RET-04)
     * @description Stores one original PNG privately through the FEAT-COM-06 upload and records it as direct evidence of the return. The server fixes the waybill (the return's tracking code), the actor, the capture time and the SHA-256 of the stored bytes; the body carries the media only. Requires shipment:receive_return or iam:shop_config and the return's warehouse or branch scope. Unknown, malformed or other-shop return ids give 404 RETURN_NOT_FOUND.
     */
    post: operations['captureReturnDirectEvidence'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/carrier-health': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-CAR-07. Read-only connector health per connected carrier account, for the same audience and account scope as listCarrierAccounts. Error rate and latency cover the last window_minutes; last success/failure and freshness look back at most seven days. Status is UNKNOWN before any call is recorded, DOWN at an error rate of at least 50 % over 5 or more calls, STALE without a successful call in the last 60 minutes, DEGRADED at an error rate of at least 5 % or p95 latency of at least 5000 ms over 5 or more calls, and HEALTHY otherwise. No carrier is called to answer this request. */
    get: operations['listCarrierHealth'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/exceptions': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-EXC-02 A1. The prioritized exception workbox (SCR-EXC-01) for the caller's shop, read-only. Requires shipment:track_exceptions; the session, permission and branch/warehouse grants are re-read in one snapshot. A case is visible tenant-wide (Owner or search:tenant_wide) or when every branch or warehouse it names is granted; a case naming neither is visible tenant-wide only. Without status, finished cases (RESCUED, RETURNED, UNRESOLVED) are left out. Order is earliest deadline first, then higher COD, then older case, then id. due_state is OVERDUE once deadline_at has passed, DUE_SOON within 4 hours, else ON_TRACK, at meta.evaluated_at. Responses are Cache-Control private, no-store and carry no ETag. A request with a body gets 400 VALIDATION_ERROR. A2 filters (carrier, warehouse, owner, due state, age, COD and failed attempts) only narrow the caller's scope; each key at most once; a min above its max is 400 naming the max field. failed_attempts counts the shipment's carrier events whose raw status the carrier's FEAT-TRK-03 mapping version in force at the event maps to DELIVERY_FAILED; unmapped statuses never count. */
    get: operations['listExceptionWorkbox'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/notifications': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listNotifications'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/notifications/unread-count': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['getNotificationUnreadCount'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/notifications/{id}/read': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['markNotificationRead'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/notifications/read-all': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['markAllNotificationsRead'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/notification-deliveries': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get: operations['listAdminNotificationDeliveries'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/notification-deliveries/{delivery_id}/redeliver': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    post: operations['redeliverNotificationDelivery'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/audit-logs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * List the shop's immutable audit log, newest first (FEAT-ADM-03)
     * @description Requires a live session and audit:view, re-checked with the session, user, role and grants in one snapshot on every page. Readers other than the owner also need the `*` store scope. Only rows of the session merchant are listed. Entity and actor IDs are disclosed only as UUIDs. Recorded before/after values are disclosed only for a per-resource-type allowlist of state fields (status, flags, roles, permission codes and the shop's own UUID scopes); every other field is withheld and flagged. Reasons, IP addresses and actor labels are never returned. Any request body is ignored. Responses are sent with `Cache-Control: private, no-store` and no ETag.
     */
    get: operations['listAuditLogs'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/lifecycle': {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    /**
     * Read a shop's lifecycle state and change history (FEAT-ADM-05)
     * @description Active, shopless PLATFORM_ADMIN with an MFA session only (403 MFA_REQUIRED otherwise). Returns the state, its version and the latest 20 history rows. RESTRICTED and SUSPENDED shops get 403 SHOP_RESTRICTED on new work (shipment create, update and cancel, bulk create, source-order imports, quotes, pickup requests and carrier-account connect). A CLOSED shop keeps only its owner for reads and export; other users get 403 SHOP_CLOSED at login and on every request.
     */
    get: operations['getShopLifecycle'];
    /**
     * Change a shop's lifecycle state with a reason and note (FEAT-ADM-05)
     * @description Needs MFA assurance on the admin session (403 MFA_REQUIRED). The shop row is locked, the expected_version must match (409 VERSION_CONFLICT) and the immutable audit row is written in the same transaction. Repeating the current state changes nothing. REOPEN is only valid for a move to ACTIVE.
     */
    put: operations['setShopLifecycle'];
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/finance/usage-preview': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description Monthly recorded billing usage across all active shops for an active, shopless platform administrator whose session passed MFA (403 MFA_REQUIRED otherwise). Authorization and totals share a repeatable-read snapshot. Private, no-store. */
    get: operations['getAdminFinanceUsagePreview'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/jobs/outbox-events': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /** @description FEAT-ADM-02. Read-only outbox queue inspection for Ship Dễ platform operators (an active PLATFORM_ADMIN user without a shop). Lists events in one inspectable status, oldest scheduled first, with queue counts per status. FAILED events have exhausted their retries (dead letter). Payload and error text are never returned; correlation_id is returned only when it is a UUID. Query parameters are validated after authorization. Responses carry Cache-Control private, no-store. */
    get: operations['listAdminOutboxEvents'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/jobs/outbox-events/{id}/requeue': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-ADM-02 A2. Returns a dead-lettered outbox event to PENDING, due now, for one more dispatch round under the dispatcher's own retry limit; attempts restarts at 0 for that round. Only event types whose worker is safe to run again are requeueable (409 OUTBOX_EVENT_NOT_REQUEUEABLE otherwise; notification email recovery is FEAT-COM-09). Only an active PLATFORM_ADMIN user without a shop. The event must still be FAILED at expected_version; otherwise 409 STALE_OUTBOX_EVENT, so a repeated command, or one made before any later change to the event, changes nothing. One audit row per command. The body is exactly {"expected_version": integer} and is validated after authorization; an id that is not a known event gets 404. Responses carry Cache-Control private, no-store. */
    post: operations['requeueAdminOutboxEvent'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/jobs/outbox-events/{id}/discard': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-ADM-02 A2. Marks a dead-lettered outbox event DISCARDED; no dispatcher or worker picks it up again and it leaves the dead-letter count. Only an active PLATFORM_ADMIN user without a shop. The event must still be FAILED at expected_version; otherwise 409 STALE_OUTBOX_EVENT, so a repeated command, or one made before any later change to the event, changes nothing. One audit row per command. The body is exactly {"expected_version": integer} and is validated after authorization; an id that is not a known event gets 404. Responses carry Cache-Control private, no-store. */
    post: operations['discardAdminOutboxEvent'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/tracking-reconciliation': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    get?: never;
    put?: never;
    /** @description FEAT-TRK-02 A2b. Reconciles one shop's carrier tracking now (runbook webhook backlog). Only an active PLATFORM_ADMIN user without a shop. The shop's waiting shipments whose last poll succeeded (or that were never polled), with no lease and not polled in the last 5 minutes, become due now; shipments backing off after a failure, deferred, FINAL or SKIPPED keep their schedule. One audit row (TRACKING_RECONCILIATION_REQUESTED) is written with that pull-forward before any carrier call; then the tracking poller runs for this shop only, with its fixed batch of 50, lease, account isolation and pre-call checks, and the answer is that run's outcome. Shipments beyond the batch are polled by the scheduled runs. The route reads no body. The shop id is checked after authorization; a non-UUID or unknown shop is 404 SHOP_NOT_FOUND. With no carrier tracking source configured the answer is 409 TRACKING_POLL_UNAVAILABLE and nothing is written. Responses carry Cache-Control private, no-store. */
    post: operations['reconcileShopTracking'];
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
  '/admin/shops/{merchant_id}/audit-logs': {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    /**
     * Ship Dễ support reads one shop's audit log inside the shop's consent (FEAT-ADM-03 A3)
     * @description Only an active PLATFORM_ADMIN user without a shop, on a live session, and only while the shop holds a FEAT-SEC-02 support access grant that is neither withdrawn nor expired (any purpose). No grant, an expired or withdrawn grant, an unknown shop and a non-UUID shop ID all answer 403 SUPPORT_ACCESS_REQUIRED. Query parameters, projection, masking, paging and errors are those of listAuditLogs and are validated after the operator and consent checks. Each served page writes one `support_access.audit_log_read` row into the shop's own audit log naming the grant, its purpose and expiry, and the number of items served; refused or invalid requests write nothing. A withdrawal committed before the read is always honoured. Any request body is ignored. Responses are sent with `Cache-Control: private, no-store` and no ETag.
     */
    get: operations['listSupportAuditLogs'];
    put?: never;
    post?: never;
    delete?: never;
    options?: never;
    head?: never;
    patch?: never;
    trace?: never;
  };
}
export type webhooks = Record<string, never>;
export interface components {
  schemas: {
    AbsentAccountingAmount: {
      value: null;
      /** @constant */
      reason: 'SOURCE_ABSENT';
    };
    /** @enum {string} */
    ShopLifecycleState: 'ACTIVE' | 'RESTRICTED' | 'SUSPENDED' | 'CLOSED';
    /** @enum {string} */
    ShopLifecycleReason: 'NON_PAYMENT' | 'ABUSE' | 'SHOP_REQUEST' | 'PLATFORM_REVIEW' | 'REOPEN';
    ShopLifecycleCommand: {
      state: components['schemas']['ShopLifecycleState'];
      expected_version: number;
      reason: components['schemas']['ShopLifecycleReason'];
      note: string;
    };
    ShopLifecycleRecord: {
      /** Format: uuid */
      merchant_id: string;
      shop_name: string;
      state: components['schemas']['ShopLifecycleState'];
      version: number;
      history: {
        version: number;
        state: components['schemas']['ShopLifecycleState'];
        previous_state: components['schemas']['ShopLifecycleState'] | null;
        reason: components['schemas']['ShopLifecycleReason'] | null;
        note: string | null;
        actor_id: string | null;
        /** Format: date-time */
        changed_at: string;
      }[];
    };
    ShopLifecycleResponse: {
      data: components['schemas']['ShopLifecycleRecord'];
      meta: {
        correlation_id: string;
      };
    };
    AdminFinanceUsage: {
      period: string;
      /** @constant */
      timezone: 'Asia/Ho_Chi_Minh';
      /** @constant */
      scope: 'AUTHORIZED_AGGREGATE';
      /** @enum {unknown} */
      coverage: 'EMPTY' | 'COMPLETE' | 'PARTIAL' | 'UNPRICED';
      /** @constant */
      audit_capture_coverage: 'UNKNOWN';
      /** Format: date-time */
      observed_at: string;
      /** Format: date-time */
      start_inclusive: string;
      /** Format: date-time */
      end_exclusive: string;
      charges: number;
      waivers: number;
      reinstatements: number;
      total_lines: number;
      priced_lines: number;
      unpriced_lines: number;
      net_units: number;
      gross_charge_vnd: number | null;
      waiver_vnd: number | null;
      reinstatement_vnd: number | null;
      net_usage_vnd: number | null;
      gross_recognized_revenue_vnd: components['schemas']['AbsentAccountingAmount'];
      recognized_adjustments_vnd: components['schemas']['AbsentAccountingAmount'];
      net_recognized_revenue_vnd: components['schemas']['AbsentAccountingAmount'];
      direct_cost_vnd: components['schemas']['AbsentAccountingAmount'];
      gross_profit_vnd: {
        value: null;
        /** @constant */
        reason: 'INPUTS_UNAVAILABLE';
      };
    };
    AddressNormalizeInput: {
      /** @description Free text such as "Tp HCM"; must not be blank. */
      province: string;
      /** @description Optional; omit to search wards across the province. null is rejected. */
      district?: string;
      /** @description Optional; null is rejected. */
      ward?: string;
    };
    /** @description FEAT-ADR-01 A2. The candidate the user confirmed in the address preview, with the preview's reference_version. On save the server matches the typed text again and accepts the choice only when it is one of the candidates of the active version. Not accepted on /orders/ingestions. */
    CanonicalAddressChoice: {
      reference_version: string;
      province_code: string;
      district_code?: string | null;
      ward_code?: string | null;
    };
    AddressUnitRef: {
      code: string;
      /** @description Official name including the unit type, e.g. "Phường Bến Nghé". */
      name: string;
    };
    AddressCandidate: {
      province: components['schemas']['AddressUnitRef'];
      district: components['schemas']['AddressUnitRef'] | null;
      ward: components['schemas']['AddressUnitRef'] | null;
    };
    AddressNormalizeResult: {
      /** @enum {string} */
      status: 'MATCHED' | 'AMBIGUOUS' | 'NOT_FOUND';
      /** @description True when more than one candidate matched. */
      requires_confirmation: boolean;
      /**
       * @description First level without a match when status is NOT_FOUND.
       * @enum {string|null}
       */
      unmatched_level: 'PROVINCE' | 'DISTRICT' | 'WARD' | null;
      candidates: components['schemas']['AddressCandidate'][];
      /** @description Reference dataset version used for the match. */
      reference_version: string;
    };
    AddressNormalizeResponse: {
      data: components['schemas']['AddressNormalizeResult'];
      meta: components['schemas']['Meta'];
    };
    ServiceabilityEndpoint: {
      /** @description Canonical province code from the address preview. */
      province_code: string;
      /** @description Optional; null is rejected. */
      district_code?: string;
      /** @description Optional; null is rejected. */
      ward_code?: string;
    };
    /** @description Weight alone; a dimension member is never accepted here (boolean false schema). */
    ServiceabilityParcelWeightOnly: {
      weight_g: number;
      length_cm?: never;
      width_cm?: never;
      height_cm?: never;
    };
    ServiceabilityParcelWithDimensions: {
      weight_g: number;
      length_cm: number;
      width_cm: number;
      height_cm: number;
    };
    ServiceabilityInput: {
      origin: components['schemas']['ServiceabilityEndpoint'];
      destination: components['schemas']['ServiceabilityEndpoint'];
      /** @description Weight alone, or weight with all three dimensions; partial dimensions are rejected. */
      parcel:
        | components['schemas']['ServiceabilityParcelWeightOnly']
        | components['schemas']['ServiceabilityParcelWithDimensions'];
      /** @description Integer VND; 0 when no COD. */
      cod_amount_vnd: number;
      goods_categories: (
        | 'GENERAL'
        | 'DOCUMENT'
        | 'FOOD'
        | 'COSMETICS'
        | 'FRAGILE'
        | 'LIQUID'
        | 'BATTERY'
        | 'FLAMMABLE'
      )[];
    };
    ServiceabilityReason: {
      /** @enum {string} */
      code:
        | 'ACCOUNT_NOT_ACTIVE'
        | 'ACCOUNT_EXPIRED'
        | 'ACCOUNT_AUTH_FAILED'
        | 'ADDRESS_LEVEL_REQUIRED'
        | 'ROUTE_NOT_SERVED'
        | 'WEIGHT_LIMIT_EXCEEDED'
        | 'SIZE_LIMIT_EXCEEDED'
        | 'COD_LIMIT_EXCEEDED'
        | 'GOODS_PROHIBITED'
        | 'GOODS_NOT_ALLOWED_FOR_SERVICE'
        | 'CARRIER_REJECTED'
        | 'CARRIER_DEGRADED'
        | 'PARTNER_CONFIRMATION_REQUIRED'
        | 'CARRIER_TIMEOUT'
        | 'CARRIER_UNAVAILABLE'
        | 'CARRIER_CHECK_UNAVAILABLE';
      /** @description Missing input such as destination.ward_code; only with ADDRESS_LEVEL_REQUIRED. */
      field?: string;
    };
    ServiceabilityOption: {
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      environment: string;
      service_code: string;
      service_type: string;
      /** @enum {string} */
      availability:
        | 'AVAILABLE'
        | 'UNSUPPORTED'
        | 'UNKNOWN_ERROR'
        | 'ACCOUNT_ACTION_REQUIRED'
        | 'INPUT_REQUIRED';
      /** @description Empty only when AVAILABLE. */
      reasons: components['schemas']['ServiceabilityReason'][];
      /** @description SHA-256 of the account */
      input_hash: string;
    };
    ServiceabilityResult: {
      /** @description Eligibility rule data version used. */
      rules_version: string;
      catalog_revision: string;
      options: components['schemas']['ServiceabilityOption'][];
    };
    ServiceabilityResponse: {
      data: components['schemas']['ServiceabilityResult'];
      meta: components['schemas']['Meta'];
    };
    /** @description Filters stored on a job. A warehouse job never has role; only an audit_logs job has entity_type, action, from_date or to_date. */
    UserExportFilters: {
      /** @description users only */
      role?: string | null;
      status?: string | null;
      /** @description audit_logs only */
      entity_type?: string | null;
      /** @description audit_logs only */
      action?: string | null;
      /** @description audit_logs only */
      from_date?: string | null;
      /** @description audit_logs only */
      to_date?: string | null;
      clamp?: boolean;
    };
    UserCsvExportRequest: {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      resource: 'users';
      /** @enum {string} */
      format: 'csv';
      /**
       * @description Defaults to true.
       * @enum {boolean}
       */
      sync?: true;
      filters?: {
        role?: string | null;
        status?: string | null;
        clamp?: boolean;
      };
    };
    WarehouseCsvExportRequest: {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      resource: 'warehouses';
      /** @enum {string} */
      format: 'csv';
      /**
       * @description Defaults to true.
       * @enum {boolean}
       */
      sync?: true;
      /** @description Warehouse exports accept no role filter. */
      filters?: {
        status?: string | null;
        clamp?: boolean;
      };
    };
    AuditLogCsvExportRequest: {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      resource: 'audit_logs';
      /** @enum {string} */
      format: 'csv';
      /**
       * @description Defaults to true.
       * @enum {boolean}
       */
      sync?: true;
      /** @description The listAuditLogs filters. from_date is inclusive and to_date exclusive; to_date must be after from_date. */
      filters?: {
        entity_type?: string | null;
        action?: string | null;
        /** Format: date-time */
        from_date?: string | null;
        /** Format: date-time */
        to_date?: string | null;
        clamp?: boolean;
      };
    };
    UserExportResponse: {
      meta: {
        correlation_id: string;
        /** Format: date-time */
        timestamp: string;
      };
      data: {
        /** Format: uuid */
        id: string;
        /** Format: uuid */
        merchant_id: string;
        /** Format: uuid */
        user_id: string;
        /** @enum {string} */
        resource: 'users' | 'warehouses' | 'audit_logs';
        /** @enum {string} */
        format: 'csv';
        /** @enum {string} */
        status: 'pending' | 'processing' | 'completed' | 'failed';
        filters?: components['schemas']['UserExportFilters'];
        total_rows: number;
        processed_rows: number;
        succeeded_rows: number;
        failed_rows: number;
        row_results?: {
          row_index: number;
          entity_id?: string;
          /** @enum {string} */
          status: 'succeeded' | 'skipped' | 'failed';
          error_code?: string;
          error_message?: string;
        }[];
        download_url?: string;
        file_name?: string;
        file_size_bytes?: number;
        checksum_sha256?: string;
        rule_version?: string;
        error_code?: string;
        error_message?: string;
        metadata?: {
          /** Format: uuid */
          export_id: string;
          /** Format: date-time */
          generated_at: string;
          /** Format: uuid */
          merchant_id: string;
          /** Format: uuid */
          requested_by: string;
          user_role: string;
          /** @enum {string} */
          resource: 'users' | 'warehouses' | 'audit_logs';
          /** @enum {string} */
          format: 'csv';
          filters: components['schemas']['UserExportFilters'];
          rule_version: string;
          total_rows: number;
          succeeded_rows: number;
          failed_rows: number;
          /** @description SHA-256 of serialized data rows */
          checksum_sha256: string;
          truncation_note?: string;
        };
        /** Format: date-time */
        created_at: string;
        /** Format: date-time */
        completed_at?: string;
      };
    };
    ExportJobSummary: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      user_id: string;
      /** @enum {string} */
      resource: 'users' | 'warehouses' | 'audit_logs';
      /** @enum {string} */
      format: 'csv';
      /** @enum {string} */
      status: 'pending' | 'processing' | 'completed' | 'failed';
      filters?: components['schemas']['UserExportFilters'];
      total_rows: number;
      processed_rows: number;
      succeeded_rows: number;
      failed_rows: number;
      file_name?: string;
      file_size_bytes?: number;
      checksum_sha256?: string;
      error_code?: string;
      rule_version?: string;
      download_url?: string;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      completed_at?: string;
      /** Format: date-time */
      expires_at?: string;
    };
    ExportJobListResponse: {
      data: {
        items: components['schemas']['ExportJobSummary'][];
        next_cursor: string | null;
      };
      meta: {
        correlation_id: string;
        /** Format: date-time */
        timestamp: string;
      };
    };
    /** @enum {string} */
    SupportStatus: 'OPEN' | 'IN_PROGRESS' | 'WAITING_FOR_SHOP' | 'RESOLVED';
    /** @enum {string} */
    SupportContext: 'NONE' | 'ORDER' | 'SHIPMENT' | 'STATEMENT' | 'CLAIM' | 'DISCREPANCY';
    FormDraftSave: {
      /** @description Version last read, or null for a new draft (the discarded_version of a DRAFT_DISCARDED answer after a discard). Required so every save states what it was based on. */
      version: number | null;
      fields: components['schemas']['SupportRequestDraftFields'];
      /**
       * Format: uuid
       * @description FEAT-COM-08 D8: id of the form instance saving (one per open form). A support request created with the same draft_writer discards the draft this form saved, even a save whose answer was lost.
       */
      writer?: string | null;
    };
    /** @description Partial support request input. Values are not validated against submit rules until submission. */
    SupportRequestDraftFields: {
      subject?: string;
      description?: string;
      context_type?: string;
      context_id?: string;
    };
    FormDraft: {
      /** @enum {string} */
      form_key: 'support_request';
      version: number;
      fields: components['schemas']['SupportRequestDraftFields'];
      /** Format: date-time */
      saved_at: string;
      /** Format: date-time */
      expires_at: string;
    };
    FormDraftConflict: components['schemas']['ErrorResponse'] & {
      /** @description FEAT-COM-08 D8: one variant per code. A DRAFT_DISCARDED answer without discarded_version or discarded_by_create is invalid. */
      error:
        | {
            /** @constant */
            code: 'CONFLICT';
            /** @description Version of the unexpired draft, or null when none exists. */
            current_version: number | null;
          }
        | {
            /** @constant */
            code: 'DRAFT_DISCARDED';
            /** @description Always null: no unexpired draft exists. */
            current_version: null;
            /** @description Send it as version to start a new draft. */
            discarded_version: number;
            /**
             * Format: uuid
             * @description The draft_create_id of the support request create whose transaction wrote this tombstone, or null when a DELETE ended the draft. Always present. A form ends its unsent text only when this equals the id of its own create (FEAT-COM-08 D8).
             */
            discarded_by_create: string | null;
          };
    };
    FormDraftResponse: {
      data: components['schemas']['FormDraft'];
      meta: components['schemas']['Meta'];
    };
    SavedListViewCreate: {
      /** @description Normalised to NFC before it is checked and stored. The NFC form holds 1-80 Unicode code points, with no leading or trailing whitespace, control characters or lone surrogates. The wire bound is 320 code points because one NFC code point decomposes into at most 4 (for example U+1F82), so a decomposed name of 80 NFC characters is still accepted. A longer NFC form returns 400 VALIDATION_ERROR on field name. */
      name: string;
      /** @description List parameters as the list route takes them. All three lists accept page, limit, sort and status; users also accept role and search. */
      query: {
        [key: string]: string;
      };
      /** @description Visible columns in display order, from the list's column allowlist. */
      columns: string[];
    };
    SavedListView: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      list_key: 'warehouses' | 'branches' | 'users';
      name: string;
      query: {
        [key: string]: string;
      };
      columns: string[];
      /** Format: date-time */
      created_at: string;
    };
    /** @description A saved view re-validated for apply; the SavedListView fields plus query_string, in one closed object. */
    SavedListViewApplied: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      list_key: 'warehouses' | 'branches' | 'users';
      name: string;
      query: {
        [key: string]: string;
      };
      columns: string[];
      /** Format: date-time */
      created_at: string;
      /** @description URL-encoded parameters in canonical order, ready for the list route. */
      query_string: string;
    };
    SavedListViewResponse: {
      data: components['schemas']['SavedListView'];
      meta: components['schemas']['Meta'];
    };
    SavedListViewApplyResponse: {
      data: components['schemas']['SavedListViewApplied'];
      meta: components['schemas']['Meta'];
    };
    SavedListViewListResponse: {
      data: components['schemas']['SavedListView'][];
      meta: components['schemas']['Meta'];
    };
    ViettelPostStatusNotification: {
      TOKEN: string;
      DATA: {
        ORDER_NUMBER: string | number;
        ORDER_REFERENCE?: string | null;
        ORDER_STATUS: number | string;
        /** @description RFC 3339 or local Viet Nam time in DD/MM/YYYY HH:mm:ss format. */
        ORDER_STATUSDATE: string;
      };
    };
    CarrierWebhookReceipt: {
      /**
       * Format: uuid
       * @description Stored delivery; the original one for a duplicate.
       */
      event_id: string;
      /** @enum {string} */
      status: 'ACCEPTED' | 'DUPLICATE';
      /** Format: date-time */
      received_at: string;
    };
    CarrierWebhookReceiptResponse: {
      data: components['schemas']['CarrierWebhookReceipt'];
      meta: components['schemas']['Meta'];
    };
    CarrierWebhookSecretRotateInput: {
      /**
       * @description Explicit bounded overlap in seconds during which the immediate previous key remains accepted (0 = immediate cutoff, max 86400).
       * @default 3600
       */
      overlap_seconds: number;
    };
    CarrierWebhookSecret: {
      /** Format: uuid */
      account_id: string;
      key_version: number;
      signature_prefix: string;
      /** @description 64-character lowercase hex encoding of the 32-byte HMAC-SHA256 webhook signing key; decode from hex to 32 raw bytes when signing. */
      secret: string;
      /** @enum {string} */
      secret_encoding: 'hex';
      previous_key_version: number | null;
      /** Format: date-time */
      previous_expires_at: string | null;
      /** Format: date-time */
      rotated_at: string | null;
    };
    CarrierWebhookSecretResponse: {
      data: components['schemas']['CarrierWebhookSecret'];
      meta: components['schemas']['Meta'];
    };
    SupportRequestCreate: {
      /** @description Minimum length applies after trimming. */
      subject: string;
      /** @description Minimum length applies after trimming. */
      description: string;
      context_type?: components['schemas']['SupportContext'];
      /** Format: uuid */
      context_id?: string | null;
      /** @description FEAT-COM-08 D8: the support_request draft version this form last knew (null: none). The transaction that creates the ticket discards the caller's draft (a held tombstone at the next version, as DELETE) unless a live draft is newer than this version and was saved by another writer, which is kept. A replay of the same Idempotency-Key discards nothing. Omit both draft fields to leave drafts untouched. */
      draft_version?: number | null;
      /**
       * Format: uuid
       * @description FEAT-COM-08 D8: the writer id this form sends with its draft saves; a live draft it wrote is discarded whatever its version.
       */
      draft_writer?: string | null;
      /**
       * Format: uuid
       * @description FEAT-COM-08 D8: the client's id for this create, fixed with the command (a retry sends the same body). Recorded on the tombstone this create writes and returned as discarded_by_create in DRAFT_DISCARDED answers.
       */
      draft_create_id?: string | null;
    } & (
      | {
          /** @constant */
          context_type?: 'NONE';
          context_id?: null;
        }
      | {
          /** @enum {string} */
          context_type: 'ORDER' | 'SHIPMENT' | 'STATEMENT' | 'CLAIM' | 'DISCREPANCY';
          /**
           * Format: uuid
           * @description Must belong to the authenticated shop.
           */
          context_id: string;
        }
    );
    SupportRequestSummary: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      merchant_id: string;
      /** Format: uuid */
      creator_id: string;
      subject: string;
      status: components['schemas']['SupportStatus'];
      version: number;
      context_type: components['schemas']['SupportContext'];
      context_id: string | null;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
      /**
       * Format: date-time
       * @description When the ticket was resolved; null unless RESOLVED.
       */
      resolved_at: string | null;
    };
    SupportStatusChange: {
      status: components['schemas']['SupportStatus'];
      /** @description The version the caller last read. */
      version: number;
      /** @description Unicode code points after NFC; must not be blank. Stored as a shop reply. */
      reason: string;
    };
    SupportStatusChanged: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      status: 'OPEN';
      version: number;
      resolved_at: null;
      /**
       * Format: uuid
       * @description The shop reply that holds the reason.
       */
      reply_id: string;
    };
    SupportReplyCreate: {
      /** @description Unicode code points after NFC; must not be blank. */
      message: string;
    };
    SupportReply: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      request_id: string;
      /** @enum {string} */
      author_role: 'SHOP' | 'SHIPDE_OPERATOR';
      message: string;
      /** Format: date-time */
      created_at: string;
    };
    AdminCreateShopInput: {
      merchant_name: string;
      full_name?: string;
      /** Format: email */
      email?: string;
      phone?: string;
      password?: string;
    };
    AdminCreateShopResponse: {
      /** @example true */
      success: boolean;
      data: {
        merchant: {
          /** Format: uuid */
          id: string;
          name: string;
          code: string;
          status: string;
          /** Format: date-time */
          created_at: string;
        };
        user: {
          /** Format: uuid */
          id: string;
          /** Format: uuid */
          merchant_id: string;
          full_name: string;
          email?: string | null;
          phone?: string | null;
          role: string;
          status: string;
          /** Format: date-time */
          email_verified_at?: string | null;
          /** Format: date-time */
          phone_verified_at?: string | null;
        };
        password_is_temporary: boolean;
      };
      meta?: components['schemas']['Meta'];
    };
    /** @description Counts by stored status or account role. An absent key has zero accounts or shops. */
    AdminOverviewCounts: {
      [key: string]: number;
    };
    AdminOverview: {
      shops_by_status: components['schemas']['AdminOverviewCounts'];
      users_by_role: components['schemas']['AdminOverviewCounts'];
      registrations: {
        /** Format: date */
        start: string;
        count: number;
      }[];
      shops: {
        /** Format: uuid */
        id: string;
        name: string;
        users_by_role: components['schemas']['AdminOverviewCounts'];
      }[];
      /** Format: uuid */
      next_after: string | null;
    };
    AdminListShopsResponse: {
      /** @example true */
      success: boolean;
      data: {
        shops: {
          /** Format: uuid */
          id: string;
          name: string;
          code: string;
          status: string;
          lifecycle_state?: components['schemas']['ShopLifecycleState'];
          /** Format: date-time */
          created_at: string;
          user_count?: number;
          owner?: {
            id?: string;
            full_name?: string;
            email?: string | null;
            phone?: string | null;
          } | null;
        }[];
        total: number;
      };
      meta?: components['schemas']['Meta'];
    };
    /** @description At least one of email and phone is required. Both are accepted when valid. */
    RegisterRequest:
      | {
          merchant_name: string;
          full_name: string;
          /** Format: email */
          email?: string;
          phone?: string;
          /** Format: password */
          password: string;
          terms_accepted: boolean;
          terms_version: string;
        }
      | unknown
      | unknown;
    RegistrationResponse: {
      data: {
        /** @enum {string} */
        status: 'PENDING_VERIFICATION';
        email?: string;
        phone?: string;
        message?: string;
      };
      meta: components['schemas']['Meta'];
    };
    VerifyEmailRequest: {
      token: string;
    };
    VerifyPhoneRequest: {
      phone: string;
      otp: string;
    };
    VerifyResponse: {
      data: {
        /** Format: uuid */
        user_id: string;
        /** Format: uuid */
        merchant_id: string;
        /** @enum {string} */
        status: 'PENDING_VERIFICATION' | 'ACTIVE';
        /** @enum {string} */
        channel: 'email' | 'phone';
        verified: boolean;
      };
      meta: components['schemas']['Meta'];
    };
    ResendVerificationRequest: {
      identifier: string;
      /** @enum {string} */
      channel: 'email' | 'phone';
    };
    ResendVerificationResponse: {
      data: {
        /** @enum {string} */
        status: 'SENT' | 'RATE_LIMITED';
        /** @enum {string} */
        channel: 'email' | 'phone';
        cooldown_seconds?: number;
      };
      meta: components['schemas']['Meta'];
    };
    LoginRequest: {
      /** @description Email or Vietnamese phone number of the account. */
      identifier: string;
      /** Format: password */
      password: string;
      /** @default false */
      remember_device: boolean;
    };
    AuthenticatedUser: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      merchant_id: string;
      full_name: string;
      email?: string | null;
      phone?: string | null;
      /** @enum {string} */
      role: 'OWNER' | 'OPS_CSKH' | 'WAREHOUSE' | 'ACCOUNTANT';
      /** @enum {string} */
      status: 'ACTIVE' | 'PENDING_VERIFICATION' | 'SUSPENDED' | 'DISABLED' | 'INVITED';
      /** Format: date-time */
      email_verified_at?: string | null;
      /** Format: date-time */
      phone_verified_at?: string | null;
      /** Format: date-time */
      created_at: string;
    };
    AuthenticatedMerchant: {
      /** Format: uuid */
      id: string;
      name: string;
      business_code?: string | null;
      phone?: string | null;
      email?: string | null;
      address?: string | null;
      status?: string | null;
      /** Format: date-time */
      created_at: string;
    };
    AuthResponse: {
      data: {
        /** @enum {string} */
        status: 'AUTHENTICATED' | 'MFA_REQUIRED' | 'ORG_SELECTION_REQUIRED';
        access_token?: string;
        /** @description Access token lifetime in seconds (present when access_token is returned). */
        expires_in?: number;
        challenge_id?: string;
        user?: components['schemas']['AuthenticatedUser'];
        merchant?: components['schemas']['AuthenticatedMerchant'];
      };
      meta: components['schemas']['Meta'];
    };
    LoginOtpRequestRequest: {
      /** @description Email or Vietnamese phone number of the account. */
      identifier: string;
    };
    LoginOtpChallengeResponse: {
      data: {
        /** @enum {string} */
        status: 'OTP_SENT';
        /** @enum {string} */
        channel: 'email' | 'phone';
        /** @description Masked recipient, e.g. m***@shipde.vn or 0901***4567. */
        recipient_masked: string;
        cooldown_seconds: number;
        expires_in_seconds: number;
        message: string;
      };
      meta: components['schemas']['Meta'];
    };
    LoginOtpVerifyRequest: {
      /** @description Email or Vietnamese phone number of the account. */
      identifier: string;
      otp: string;
    };
    ShopEntitlementCommand: {
      enabled: boolean;
      expected_version: number;
      /** @enum {string} */
      reason: 'SHOP_REQUEST' | 'PLATFORM_REVIEW';
    };
    ShopEntitlementResponse: {
      data: {
        /** Format: uuid */
        merchant_id: string;
        shop_name: string;
        /** @enum {string} */
        capability_id: 'CARRIER_PERFORMANCE_READ';
        enabled: boolean;
        /** @enum {string} */
        source: 'default' | 'explicit';
        version: number;
      };
      meta: {
        correlation_id: string;
      };
    };
    ShopInput: {
      name: string;
      legal_name?: string;
      tax_code?: string;
      /** @default Asia/Ho_Chi_Minh */
      timezone: string;
    };
    ShopProfile: {
      /** Format: uuid */
      id: string;
      name: string;
      code: string;
      status: string;
      legal_name?: string | null;
      tax_code?: string | null;
      contact_email?: string | null;
      contact_phone?: string | null;
      legal_address?: string | null;
      billing_email?: string | null;
      billing_address?: string | null;
      bank_name?: string | null;
      bank_account_number?: string | null;
      bank_account_name?: string | null;
      bank_branch?: string | null;
      /** @default Asia/Ho_Chi_Minh */
      timezone: string;
      /** @default VND */
      currency: string;
      /**
       * @default SHOP
       * @enum {string}
       */
      default_fee_payer: 'SHOP' | 'RECIPIENT';
      /**
       * @default g
       * @enum {string}
       */
      default_weight_unit: 'g' | 'kg';
      /** @default false */
      auto_routing_enabled: boolean;
      operating_notes?: string | null;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
    };
    UpdateShopProfileInput: {
      name?: string;
      legal_name?: string | null;
      tax_code?: string | null;
      contact_email?: string | null;
      contact_phone?: string | null;
      legal_address?: string | null;
      billing_email?: string | null;
      billing_address?: string | null;
      bank_name?: string | null;
      bank_account_number?: string | null;
      bank_account_name?: string | null;
      bank_branch?: string | null;
      timezone?: string;
      currency?: string;
      /** @enum {string} */
      default_fee_payer?: 'SHOP' | 'RECIPIENT';
      /** @enum {string} */
      default_weight_unit?: 'g' | 'kg';
      auto_routing_enabled?: boolean;
      operating_notes?: string | null;
    };
    ShopProfileResponse: {
      success: boolean;
      data: components['schemas']['ShopProfile'];
      meta: components['schemas']['Meta'];
    };
    ListShopsResponse: {
      success: boolean;
      data: {
        shops: components['schemas']['ShopProfile'][];
      };
      meta: components['schemas']['Meta'];
    };
    Branch: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      merchant_id: string;
      name: string;
      code: string;
      address?: string | null;
      phone?: string | null;
      is_default: boolean;
      /** @enum {string} */
      status: 'ACTIVE' | 'INACTIVE';
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
    };
    CreateBranchInput: {
      name: string;
      code: string;
      address?: string | null;
      phone?: string | null;
      /** @default false */
      is_default: boolean;
      /**
       * @default ACTIVE
       * @enum {string}
       */
      status: 'ACTIVE' | 'INACTIVE';
    };
    UpdateBranchInput: {
      name?: string;
      code?: string;
      address?: string | null;
      phone?: string | null;
      is_default?: boolean;
      /** @enum {string} */
      status?: 'ACTIVE' | 'INACTIVE';
    };
    BranchActivityState: {
      /** @enum {string} */
      status?: 'ACTIVE' | 'INACTIVE';
      is_default?: boolean;
    };
    AuditLogItem: {
      /** Format: uuid */
      id: string;
      /** @description Recorded UTC time with microseconds, for example 2026-12-02T08:15:30.123456Z. */
      occurred_at: string;
      action: string;
      entity_type: string;
      /**
       * Format: uuid
       * @description Null when the recorded resource ID is not a UUID (it may be free text).
       */
      entity_id: string | null;
      /**
       * Format: uuid
       * @description Null for a system action or an actor not recorded as a user UUID.
       */
      actor_user_id: string | null;
      /** @description Allowlisted recorded values before the change; null when none can be disclosed. */
      before: components['schemas']['AuditChangeSnapshot'] | null;
      /** @description Allowlisted recorded values after the change; null when none can be disclosed. */
      after: components['schemas']['AuditChangeSnapshot'] | null;
      /** @description True when the row recorded at least one field that is withheld. */
      protected_changes: boolean;
    };
    /** @description Field name to recorded value, for the resource type's allowlisted fields only: a state name, a flag, a UUID (or null for a cleared reference), or a list of UUID scopes, `*` or permission codes. */
    AuditChangeSnapshot: {
      [key: string]: string | boolean | null | string[];
    };
    AuditLogListResponse: {
      /** @constant */
      success: true;
      data: {
        items: components['schemas']['AuditLogItem'][];
        /** @description Null on the final or empty page. */
        next_cursor: string | null;
      };
      meta: {
        /** @description Correlation ID of this GET. */
        correlation_id: string;
      };
    };
    BranchActivityItem: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      action: 'BRANCH_CREATED' | 'BRANCH_UPDATED' | 'BRANCH_ACTIVATED' | 'BRANCH_DEACTIVATED';
      /**
       * Format: uuid
       * @description Opaque recorded actor ID. Null means unavailable.
       */
      actor_id: string | null;
      /**
       * Format: date-time
       * @description Recorded UTC event time.
       */
      occurred_at: string;
      /** @description Validated ID from the originating event. Null means unavailable. */
      correlation_id: string | null;
      /** @description Null for creation or when no prior values can be disclosed. */
      before: components['schemas']['BranchActivityState'] | null;
      /** @description Null when no resulting values can be disclosed. */
      after: components['schemas']['BranchActivityState'] | null;
      /**
       * @description Partial indicates malformed evidence alongside a validated field. Protected indicates an action-only summary. Unchanged means equal recorded values.
       * @enum {string}
       */
      change: 'created' | 'recorded' | 'partial' | 'protected' | 'unavailable' | 'unchanged';
      /** @description The recorded field set includes fields outside the public projection. */
      protected_changes: boolean;
    };
    BranchActivityResponse: {
      /** @constant */
      success: true;
      data: {
        items: components['schemas']['BranchActivityItem'][];
        /** @description Null on the final or empty page. */
        next_cursor: string | null;
      };
      meta: {
        /** @description Correlation ID of this GET. */
        correlation_id: string;
      };
    };
    CarrierFallbackItem: {
      /** @enum {string} */
      capability:
        | 'ADDRESS_MAPPING'
        | 'SERVICEABILITY'
        | 'LIVE_QUOTE'
        | 'EDD_SLA'
        | 'CREATE_SHIPMENT'
        | 'LOOKUP_BY_REFERENCE'
        | 'UPDATE_SHIPMENT'
        | 'CANCEL_BEFORE_PICKUP'
        | 'LABEL'
        | 'PICKUP'
        | 'TRACKING_POLLING'
        | 'STATUS_WEBHOOK'
        | 'UPDATE_COD'
        | 'REDELIVERY'
        | 'RETURN_COMMAND'
        | 'SETTLEMENT'
        | 'CLAIM_TICKET';
      /**
       * @description Carrier capability matrix evidence for this carrier.
       * @enum {string}
       */
      evidence: 'VERIFIED_OFFICIAL' | 'PARTNER_CONFIRMATION_REQUIRED' | 'UNVERIFIED';
      /**
       * @description UNSUPPORTED comes from evidence; UNAVAILABLE from the account; never interchanged.
       * @enum {string}
       */
      state: 'API_READY' | 'UNSUPPORTED' | 'UNAVAILABLE';
      /**
       * @description API only when API_READY. MANUAL is the carrier portal; FILE is a file exchange.
       * @enum {string}
       */
      channel: 'API' | 'MANUAL' | 'FILE';
      /** @enum {string|null} */
      reason:
        | 'PARTNER_CONFIRMATION_REQUIRED'
        | 'UNVERIFIED'
        | 'ACCOUNT_NOT_VERIFIED'
        | 'TEMPORARILY_UNAVAILABLE'
        | 'ACCOUNT_INACTIVE'
        | 'OBSERVE_ONLY'
        | null;
    };
    CarrierFallbackPlan: {
      /** Format: uuid */
      account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      account_status: string;
      /**
       * Format: date
       * @description Evidence date of the capability matrix.
       */
      evidence_date: string;
      capabilities: components['schemas']['CarrierFallbackItem'][];
    };
    CarrierFallbackResponse: {
      /** @constant */
      success: true;
      data: components['schemas']['CarrierFallbackPlan'];
      meta: {
        correlation_id: string;
      };
    };
    BranchResponse: {
      success: boolean;
      data: components['schemas']['Branch'];
      meta: components['schemas']['Meta'];
    };
    ListBranchesResponse: {
      success: boolean;
      data: {
        branches: components['schemas']['Branch'][];
        /** @description Server-derived capability flag. True only when the caller holds iam:shop_config. The web UI must derive edit rights from this field, never from hardcoded role names. */
        can_edit: boolean;
      };
      meta: {
        correlation_id: string;
        /** @description Authorized branches matching the filter, across all pages. */
        total: number;
        page: number;
        /** @description Rows per page, or null when the request did not ask for paging. */
        limit: number | null;
      };
    };
    /** @description Supply content (UTF-8 CSV text) or file_base64. CSV is supported for branches and warehouses. */
    UploadImportInput: {
      /** @enum {string} */
      template_type: 'branches' | 'warehouses';
      file_name?: string;
      content?: string;
      file_base64?: string;
      mime_type?: string;
    };
    ImportRowIssue: {
      field?: string | null;
      code: string;
      message: string;
      /** @enum {string} */
      severity: 'BLOCKING' | 'WARNING';
    };
    ImportSummary: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      merchant_id: string;
      template_type: string;
      file_name: string;
      file_size: number;
      file_hash: string;
      mime_type: string;
      storage_path?: string | null;
      /** @enum {string} */
      status:
        | 'UPLOADED'
        | 'VALIDATING'
        | 'STAGED'
        | 'BLOCKED'
        | 'PROMOTED'
        | 'SUPERSEDED'
        | 'FAILED';
      revision: number;
      idempotency_key?: string | null;
      total_rows: number;
      valid_rows: number;
      error_rows: number;
      warning_rows: number;
      control_totals?: {
        [key: string]: unknown;
      } | null;
      header_mapping?:
        | {
            [key: string]: unknown;
          }[]
        | null;
      created_by_user_id?: string | null;
      promoted_by_user_id?: string | null;
      /** Format: date-time */
      promoted_at?: string | null;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
    };
    ImportRowResult: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      import_id: string;
      row_number: number;
      raw_data: {
        [key: string]: unknown;
      };
      normalized_data?: {
        [key: string]: unknown;
      } | null;
      /** @enum {string} */
      status: 'VALID' | 'ERROR' | 'WARNING';
      scope_identifier?: string | null;
      issues?: components['schemas']['ImportRowIssue'][];
      /** Format: date-time */
      created_at: string;
    };
    ImportDetailResponse: {
      success: boolean;
      data: {
        import: components['schemas']['ImportSummary'];
        mapping: {
          [key: string]: unknown;
        }[];
        preview_rows: components['schemas']['ImportRowResult'][];
        revisions: components['schemas']['ImportSummary'][];
      };
      meta: components['schemas']['Meta'];
    };
    ListImportsResponse: {
      success: boolean;
      data: components['schemas']['ImportSummary'][];
      meta: {
        correlation_id: string;
        total: number;
      };
    };
    ListImportRowsResponse: {
      success: boolean;
      data: components['schemas']['ImportRowResult'][];
      meta: {
        correlation_id: string;
        total: number;
        page: number;
        limit: number;
      };
    };
    PromoteImportResponse: {
      success: boolean;
      data: {
        /** Format: uuid */
        id: string;
        /** @enum {string} */
        status: 'PROMOTED';
        promoted_rows_count: number;
        /** Format: date-time */
        promoted_at: string;
        superseded_revisions_count: number;
      };
      meta: components['schemas']['Meta'];
    };
    DeleteBranchResponse: {
      success: boolean;
      message: string;
      meta: components['schemas']['Meta'];
    };
    Warehouse: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      merchant_id: string;
      name: string;
      code: string;
      /** @enum {string} */
      status: 'active' | 'inactive';
      is_default: boolean;
      contact_name: string;
      contact_phone: string;
      contact_email?: string | null;
      address_line: string;
      ward?: string | null;
      district: string;
      city: string;
      postal_code?: string | null;
      address_json: Record<string, never>;
      /** @description FEAT-ADR-01 A2. Canonical codes of the pickup address (city, district, ward) and their reference version; null when nothing was matched or confirmed. */
      canonical_address?: components['schemas']['CanonicalAddressChoice'] | null;
      use_different_return_address: boolean;
      return_contact_name?: string | null;
      return_contact_phone?: string | null;
      return_address_line?: string | null;
      return_ward?: string | null;
      return_district?: string | null;
      return_city?: string | null;
      return_address_json?: Record<string, never> | null;
      operating_hours?: Record<string, never> | null;
      cutoff_time?: string | null;
      schedule_notes?: string | null;
      contacts_json?: Record<string, never> | null;
      /**
       * @default A6
       * @enum {string}
       */
      printer_paper_size: 'A6' | 'A5' | 'A4' | 'K80';
      /**
       * @default 203
       * @enum {integer}
       */
      printer_dpi: 203 | 300;
      printer_name?: string | null;
      /** @default false */
      printer_auto_print: boolean;
      printer_config?: Record<string, never> | null;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
    };
    CreateWarehouseInput: {
      name: string;
      code?: string;
      is_default?: boolean;
      contact_name: string;
      contact_phone: string;
      contact_email?: string | null;
      address_line: string;
      ward?: string | null;
      district: string;
      city: string;
      postal_code?: string | null;
      /** @description FEAT-ADR-01 A2. The candidate confirmed for city, district and ward. Required only when the address matches several units (else 400 canonical_address / CONFIRMATION_REQUIRED); one match is stored without it. On update the address is matched again only when this is sent or the city, district or ward text changes. */
      canonical_address?: components['schemas']['CanonicalAddressChoice'] | null;
      use_different_return_address?: boolean;
      return_contact_name?: string | null;
      return_contact_phone?: string | null;
      return_address_line?: string | null;
      return_ward?: string | null;
      return_district?: string | null;
      return_city?: string | null;
      operating_hours?: Record<string, never> | null;
      cutoff_time?: string | null;
      schedule_notes?: string | null;
      contacts_json?: Record<string, never> | null;
      /** @enum {string} */
      printer_paper_size?: 'A6' | 'A5' | 'A4' | 'K80';
      /** @enum {integer} */
      printer_dpi?: 203 | 300;
      printer_name?: string | null;
      printer_auto_print?: boolean;
      printer_config?: Record<string, never> | null;
    };
    UpdateWarehouseInput: {
      name?: string;
      code?: string;
      /** @enum {string} */
      status?: 'active' | 'inactive';
      is_default?: boolean;
      contact_name?: string;
      contact_phone?: string;
      contact_email?: string | null;
      address_line?: string;
      ward?: string | null;
      district?: string;
      city?: string;
      postal_code?: string | null;
      /** @description FEAT-ADR-01 A2. The candidate confirmed for city, district and ward. Required only when the address matches several units (else 400 canonical_address / CONFIRMATION_REQUIRED); one match is stored without it. On update the address is matched again only when this is sent or the city, district or ward text changes. */
      canonical_address?: components['schemas']['CanonicalAddressChoice'] | null;
      use_different_return_address?: boolean;
      return_contact_name?: string | null;
      return_contact_phone?: string | null;
      return_address_line?: string | null;
      return_ward?: string | null;
      return_district?: string | null;
      return_city?: string | null;
      operating_hours?: Record<string, never> | null;
      cutoff_time?: string | null;
      schedule_notes?: string | null;
      contacts_json?: Record<string, never> | null;
      /** @enum {string} */
      printer_paper_size?: 'A6' | 'A5' | 'A4' | 'K80';
      /** @enum {integer} */
      printer_dpi?: 203 | 300;
      printer_name?: string | null;
      printer_auto_print?: boolean;
      printer_config?: Record<string, never> | null;
    };
    WarehouseResponse: {
      success: boolean;
      data: components['schemas']['Warehouse'];
      meta: components['schemas']['Meta'];
    };
    ListWarehousesResponse: {
      success: boolean;
      data: components['schemas']['Warehouse'][];
      meta: {
        correlation_id: string;
        /** @description Authorized warehouses matching the filter, across all pages. */
        total: number;
        page: number;
        /** @description Rows per page, or null when the request did not ask for paging. */
        limit: number | null;
      };
    };
    /**
     * @description Operational canonical status a carrier observation may map to (FEAT-CAR-01); never DRAFT or a command state.
     * @enum {string}
     */
    TrackingCanonicalStatus:
      | 'READY_TO_PICK'
      | 'PICKING'
      | 'PICKED'
      | 'IN_TRANSIT'
      | 'OUT_FOR_DELIVERY'
      | 'DELIVERED'
      | 'DELIVERY_FAILED'
      | 'RETURNING'
      | 'RETURNED'
      | 'CANCELLED'
      | 'LOST'
      | 'DAMAGED';
    TrackingStatusResolution: {
      carrier_code: components['schemas']['CarrierCode'];
      /** @description The raw status exactly as submitted; kept for every disposition. */
      raw_status: string;
      /** @enum {string} */
      disposition: 'MAPPED' | 'UNMAPPED';
      /** @description Null when UNMAPPED; never a guessed or default status. */
      canonical_status: components['schemas']['TrackingCanonicalStatus'] | null;
      /** @enum {string|null} */
      reason: 'NO_EFFECTIVE_VERSION' | 'RAW_STATUS_NOT_MAPPED' | null;
      /** @description Null when no version is in force. */
      mapping_version: string | null;
      /** Format: date-time */
      effective_from: string | null;
      /**
       * Format: date-time
       * @description Instant the version was selected for.
       */
      resolved_at: string;
    };
    TrackingStatusResolutionResponse: {
      data: components['schemas']['TrackingStatusResolution'];
      meta: components['schemas']['Meta'];
    };
    TrackingStatusMappingEntry: {
      /** @description Raw carrier status exactly as the carrier sends it; not blank, no control characters, unique within the version. */
      raw_status: string;
      canonical_status: components['schemas']['TrackingCanonicalStatus'];
    };
    TrackingStatusMappingVersionPublishRequest: {
      /**
       * @description Canonical carrier code; the read-side aliases are not accepted on a write.
       * @enum {string}
       */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      /** @description Label unique per carrier; not blank. */
      version: string;
      /**
       * Format: date-time
       * @description Start of the version; not in the past and later than the carrier's latest start. Defaults to the request time.
       */
      effective_from?: string;
      /** @description Where the mapping comes from; not blank. */
      source: string;
      /** @description Evidence reference (document */
      evidence_ref: string;
      entries: components['schemas']['TrackingStatusMappingEntry'][];
    };
    TrackingStatusMappingVersionPublished: {
      /** Format: uuid */
      id: string;
      carrier_code: components['schemas']['CarrierCode'];
      version: string;
      /** Format: date-time */
      effective_from: string;
      source: string;
      evidence_ref: string;
      entries: components['schemas']['TrackingStatusMappingEntry'][];
      /** Format: date-time */
      created_at: string;
    };
    TrackingStatusMappingVersionPublishResponse: {
      data: components['schemas']['TrackingStatusMappingVersionPublished'];
      meta: components['schemas']['Meta'];
    };
    TrackingUnmappedStatus: {
      carrier_code: components['schemas']['CarrierCode'];
      /** @description The raw status exactly as the carrier sent it. */
      raw_status: string;
      /** Format: date-time */
      first_seen_at: string;
      /** Format: date-time */
      last_seen_at: string;
      /** @description Ingestion answers that held this raw status unmapped. */
      seen_count: number;
      /**
       * @description Reason recorded the last time it was seen.
       * @enum {string}
       */
      last_reason: 'NO_EFFECTIVE_VERSION' | 'RAW_STATUS_NOT_MAPPED';
      current: components['schemas']['TrackingStatusResolution'];
    };
    TrackingUnmappedStatusListResponse: {
      data: components['schemas']['TrackingUnmappedStatus'][];
      meta: {
        correlation_id: string;
        /** @description The canonical carrier filter applied, or null for every carrier. */
        carrier_code: components['schemas']['CarrierCode'] | null;
        page: number;
        page_size: number;
        /** @description Queue rows matching the filter. */
        total: number;
      };
    };
    CarrierAddressLevelMapping: {
      canonical_code: string;
      /** @description Null when this level has no mapping in the version. */
      carrier_identifier: string | null;
    };
    CarrierAddressResolution: {
      /**
       * @description MAPPED only when every supplied level has an identifier.
       * @enum {string}
       */
      status: 'MAPPED' | 'NOT_MAPPED';
      /** @enum {string|null} */
      reason: 'NO_EFFECTIVE_VERSION' | 'CODE_NOT_MAPPED' | null;
      /**
       * @description First supplied level without an identifier.
       * @enum {string|null}
       */
      unmapped_level: 'PROVINCE' | 'DISTRICT' | 'WARD' | null;
      carrier_code: components['schemas']['CarrierCode'];
      /** @description Null when no version is effective. */
      mapping_version: string | null;
      /** Format: date-time */
      effective_from: string | null;
      /**
       * Format: date-time
       * @description Exclusive end; null when open-ended.
       */
      effective_to: string | null;
      /** @description Provenance of the version. */
      source: string | null;
      /**
       * Format: date-time
       * @description Instant the version was selected for.
       */
      resolved_at: string;
      province: components['schemas']['CarrierAddressLevelMapping'];
      district: components['schemas']['CarrierAddressLevelMapping'] | null;
      ward: components['schemas']['CarrierAddressLevelMapping'] | null;
    };
    CarrierAddressResolutionResponse: {
      data: components['schemas']['CarrierAddressResolution'];
      meta: components['schemas']['Meta'];
    };
    CarrierCapability: {
      /** @description Upper snake case capability code, for example QUOTE, CREATE or AUTHENTICATE. */
      capability: string;
      /** @enum {string} */
      support:
        | 'SUPPORTED'
        | 'UNSUPPORTED'
        | 'PARTNER_CONFIRMATION_REQUIRED'
        | 'TEMPORARILY_UNAVAILABLE';
      /** @enum {string} */
      evidence_level:
        | 'VERIFIED_OFFICIAL'
        | 'VERIFIED_PARTNER'
        | 'COMMUNITY_INDICATION'
        | 'UNVERIFIED';
      /** @enum {string} */
      source:
        | 'CATALOG_DEFAULT'
        | 'CONNECTION_TEST'
        | 'CARRIER_CALL'
        | 'PARTNER_CONFIRMATION'
        | 'OFFICIAL_DOCUMENTATION';
      /** @description Non-secret command id or document URL without query, fragment or userinfo. */
      source_ref: string | null;
      /**
       * Format: date-time
       * @description When the account evidence was observed; null for a catalog default.
       */
      observed_at: string | null;
      verified_for_account: boolean;
    };
    CarrierAccountCapabilities: {
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      alias: string;
      /** @enum {string} */
      environment: 'sandbox' | 'production';
      capabilities: components['schemas']['CarrierCapability'][];
    };
    CarrierCapabilityListResponse: {
      data: components['schemas']['CarrierAccountCapabilities'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
    };
    /**
     * @description Canonical carrier code. Legacy aliases VTP (VIETTEL_POST) and JT_EXPRESS (JT) are normalized at API boundaries.
     * @enum {string}
     */
    CarrierCode: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
    CarrierResponse: {
      /** Format: uuid */
      id: string;
      code: components['schemas']['CarrierCode'];
      name: string;
      logo_url: string | null;
      is_active: boolean;
      evidence_level: string;
      description: string | null;
      catalog_revision: string;
    };
    CarrierServiceResponse: {
      /** Format: uuid */
      id: string;
      code: string;
      name: string;
      /** @enum {string} */
      service_type: 'STANDARD' | 'FAST';
      description: string;
      is_active: boolean;
      evidence_level: string;
      source_revision: string;
    };
    CarrierDetailResponse: components['schemas']['CarrierResponse'] & {
      services: components['schemas']['CarrierServiceResponse'][];
    };
    CarrierListResponse: {
      catalog_revision: string;
      data: components['schemas']['CarrierResponse'][];
    };
    CarrierDetailResponseEnvelope: {
      catalog_revision: string;
      data: components['schemas']['CarrierDetailResponse'];
    };
    CanonicalStatusResponse: {
      code: string;
      /** @enum {string} */
      category:
        | 'COMMAND'
        | 'OPERATIONAL_PRE_TRANSIT'
        | 'OPERATIONAL_IN_TRANSIT'
        | 'OPERATIONAL_TERMINAL';
      label: string;
      description: string;
      stage_order: number;
      catalog_revision: string;
    };
    CanonicalStatusListResponse: {
      catalog_revision: string;
      data: components['schemas']['CanonicalStatusResponse'][];
    };
    FeeComponentResponse: {
      code: string;
      name: string;
      /** @enum {string} */
      category: 'BASE' | 'SURCHARGE' | 'COD' | 'INSURANCE' | 'RETURN' | 'VAT';
      description: string;
      is_refundable: boolean;
      vat_applicable: boolean;
      catalog_revision: string;
    };
    FeeComponentListResponse: {
      catalog_revision: string;
      data: components['schemas']['FeeComponentResponse'][];
    };
    CompatibilityMappingResponse: {
      catalog_revision: string;
      carrier_code: string | null;
      /** @enum {string} */
      domain: 'CARRIER_ALIAS' | 'STATUS' | 'FEE';
      raw_key: string;
      canonical_code: string | null;
      /** @enum {string} */
      disposition: 'MAPPED' | 'UNMAPPED';
    };
    CompatibilityMappingListResponse: {
      catalog_revision: string;
      data: components['schemas']['CompatibilityMappingResponse'][];
    };
    CarrierCredentialRotateInput: {
      credential: {
        token: string;
      };
      /**
       * Format: date-time
       * @description FEAT-CAR-05 A2. Optional owner-declared expiry of the new token (RFC 3339 with offset, in the future, at most 10 years ahead). Once it passes on an ACTIVE or DEGRADED account the account becomes EXPIRED and EVT-COM-09-02 is published; the notice resolves after a newer token is rotated in and tested. Bound into the Idempotency-Key receipt.
       */
      expires_at?: string;
    };
    CarrierCredentialLifecycleResult: {
      /** Format: uuid */
      id: string;
      /**
       * @description Account state committed by the command.
       * @enum {string}
       */
      status: 'TESTING' | 'REVOKED';
      /** @description Current credential version number; null once the credential is revoked. */
      credential_version: number | null;
    };
    CarrierCredentialLifecycleResponse: {
      data: components['schemas']['CarrierCredentialLifecycleResult'];
      meta: components['schemas']['Meta'];
    };
    CarrierCatalogRevisionSummary: {
      catalog_revision: string;
      /** @description True for the revision tenant catalog reads currently serve. */
      live: boolean;
      counts: {
        carriers: number;
        services: number;
        statuses: number;
        fee_components: number;
        mappings: number;
        /** @description Compatibility rows with disposition UNMAPPED. */
        unmapped_mappings: number;
      };
    };
    CarrierCatalogRevisionListResponse: {
      data: components['schemas']['CarrierCatalogRevisionSummary'][];
      meta: {
        correlation_id: string;
        /** @description The revision tenant reads serve; it may be absent from data if no rows exist. */
        live_revision: string;
        /** @description True when more than 100 revisions exist and older ones were left out. */
        truncated: boolean;
      };
    };
    CarrierCatalogDraftInput: {
      catalog_revision: string;
    };
    CarrierCatalogDraft: {
      catalog_revision: string;
      /** @description The live revision the rows were copied from. */
      source_revision: string;
      /** @enum {string} */
      status: 'DRAFT';
      counts: components['schemas']['CarrierCatalogRevisionCounts'];
    };
    CarrierCatalogDraftResponse: {
      data: components['schemas']['CarrierCatalogDraft'];
      meta: {
        correlation_id: string;
      };
    };
    CarrierCatalogPublishResponse: {
      data: {
        catalog_revision: string;
        previous_live_revision: string;
        /** @enum {string} */
        status: 'PUBLISHED';
      };
      meta: {
        correlation_id: string;
      };
    };
    CarrierCatalogRevisionCounts: {
      carriers: number;
      services: number;
      statuses: number;
      fee_components: number;
      mappings: number;
      unmapped_mappings: number;
    };
    /** @enum {string} */
    CarrierCatalogRowKind: 'carriers' | 'services' | 'statuses' | 'fee-components' | 'mappings';
    /** @description Editable fields; which ones apply depends on the kind. carriers name, description (nullable), is_active; services name, description, is_active; statuses label, description; fee-components name, description, is_refundable, vat_applicable; mappings disposition and canonical_code. */
    CarrierCatalogRowValues: {
      name?: string;
      label?: string;
      description?: string | null;
      is_active?: boolean;
      is_refundable?: boolean;
      vat_applicable?: boolean;
      /** @enum {string} */
      disposition?: 'MAPPED' | 'UNMAPPED';
      canonical_code?: string | null;
    };
    CarrierCatalogRow: {
      catalog_revision: string;
      kind: components['schemas']['CarrierCatalogRowKind'];
      /** Format: uuid */
      id: string;
      values: components['schemas']['CarrierCatalogRowValues'];
    };
    CarrierCatalogRowResponse: {
      data: components['schemas']['CarrierCatalogRow'];
      meta: {
        correlation_id: string;
      };
    };
    /** @description D3: the reference rule depends on carrier_code, so each carrier is its own variant. GHN needs its numeric shop ID; live Viettel Post needs its numeric inventory ID; GHTK sends null until verification; partner-only carriers are answered 409 before the credential is read. */
    CarrierAccountInput: components['schemas']['CarrierAccountFields'] &
      (
        | {
            /** @enum {string} */
            carrier_code: 'GHN' | 'VIETTEL_POST' | 'VTP';
            external_account_ref: string;
          }
        | {
            /** @enum {string} */
            carrier_code: 'GHTK';
            external_account_ref: null;
          }
        | {
            /** @enum {string} */
            carrier_code: 'JT' | 'JT_EXPRESS';
          }
      );
    CarrierAccountFields: {
      /**
       * @description Canonical carrier code or a legacy alias (VTP, JT_EXPRESS), matched case-sensitively and normalized. Live mode accepts VIETTEL_POST. Outside live mode VIETTEL_POST, and in all modes JT, return 409 PARTNER_CONFIRMATION_REQUIRED.
       * @enum {string}
       */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT' | 'VTP' | 'JT_EXPRESS';
      alias: string;
      /**
       * @description Requested profile only; it grants no verified capability. ACTION also needs FEAT-CAR-03 authority (built-in owner or explicitly delegated operations manager holding iam:grant_action_permission and active scopes) and fresh MFA (403 MFA_FRESH_AUTH_REQUIRED otherwise).
       * @enum {string}
       */
      permission_profile: 'OBSERVE' | 'ACTION';
      /**
       * @description Explicit carrier environment; there is no default (D4).
       * @enum {string}
       */
      environment: 'sandbox' | 'production';
      scope: components['schemas']['CarrierAccountScope'];
      /** @description Documented carrier account identifier (D3); CarrierAccountInput constrains it per carrier. */
      external_account_ref: string | null;
      credential: {
        token: string;
      };
    };
    CarrierAccountScope: {
      /** Format: uuid */
      shop_id: string;
      /**
       * Format: uuid
       * @description Null for an explicit whole-shop account (D4).
       */
      warehouse_id: string | null;
    };
    /** @enum {string} */
    CarrierPermissionProfile: 'OBSERVE' | 'ACTION';
    CarrierPermissionProfileInput: {
      permission_profile: components['schemas']['CarrierPermissionProfile'];
    };
    CarrierAccountSummary: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      alias: string;
      /** @enum {string} */
      environment: 'sandbox' | 'production';
      /** @enum {string} */
      permission_profile: 'OBSERVE' | 'ACTION';
      scope: components['schemas']['CarrierAccountScope'];
      /** @description Account state; TESTING until CAR-04 records a verification outcome. */
      status: string;
      /**
       * @description Connector health status from FEAT-CAR-07, equal to `status` in listCarrierHealth for the same account at the same evaluation time. UNKNOWN when no call is recorded.
       * @enum {string}
       */
      health: 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'STALE' | 'UNKNOWN';
      /**
       * Format: date-time
       * @description Declared expiry of the current credential. Null for revoked accounts, accounts without a single current credential, or when no expiry was declared.
       */
      credential_expires_at: string | null;
      /** Format: date-time */
      created_at: string;
    };
    CarrierAccountListResponse: {
      data: components['schemas']['CarrierAccountSummary'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
    };
    AdministrativeCodes: {
      province_code: string;
      district_code: string;
      ward_code: string;
    };
    LiveQuoteRequest: {
      origin: components['schemas']['AdministrativeCodes'];
      destination: components['schemas']['AdministrativeCodes'];
      /** @description Dimensions are optional but must be given together. */
      parcel: {
        weight_gram: number;
        length_cm?: number;
        width_cm?: number;
        height_cm?: number;
        declared_value_vnd: number;
      };
      cod_amount_vnd: number;
      service_codes?: string[];
      account_ids?: string[];
    };
    NormalizedQuoteFeeComponent: {
      /** @enum {string} */
      code:
        | 'BASE_FREIGHT'
        | 'SURCHARGE'
        | 'REMOTE_AREA_SURCHARGE'
        | 'COD_FEE'
        | 'INSURANCE_FEE'
        | 'RETURN_FEE'
        | 'OTHER_FEE'
        | 'VAT';
      /** @enum {string} */
      category: 'BASE' | 'SURCHARGE' | 'COD' | 'INSURANCE' | 'RETURN' | 'VAT';
      amount_vnd: number;
      vat_applicable: boolean;
    };
    NormalizedQuoteVat: {
      /** @enum {string} */
      state: 'SEPARATE' | 'INCLUDED' | 'EXCLUDED' | 'UNKNOWN';
      amount_vnd: number | null;
    };
    NormalizedQuoteSla: {
      /** Format: date-time */
      estimated_delivery_at: string | null;
      min_days: number | null;
      max_days: number | null;
    };
    NormalizedQuotePickupWindow: {
      /** Format: date-time */
      start_at: string;
      /** Format: date-time */
      end_at: string;
    };
    /** @description FEAT-QTE-02. Normalized carrier quote computed by normalizeCarrierQuote and quoteState at answer receipt: fee components in FEAT-CAR-01 catalog order, stated (never guessed) VAT state, SLA, pickup window, receipt time, expiry with source, and quote state (EXPIRED when already past at receipt; BR-QTE-03). All date-times are UTC and all money amounts are exact integer VND. */
    NormalizedQuoteOption: {
      service_code: string;
      fee_catalog_revision: string;
      components: components['schemas']['NormalizedQuoteFeeComponent'][];
      /** @description Known only when VAT is SEPARATE or EXCLUDED; null for INCLUDED or UNKNOWN. */
      subtotal_excl_vat_vnd: number | null;
      vat: components['schemas']['NormalizedQuoteVat'];
      total_payable_vnd: number;
      sla: components['schemas']['NormalizedQuoteSla'];
      pickup_window: components['schemas']['NormalizedQuotePickupWindow'] | null;
      /** Format: date-time */
      received_at: string;
      /**
       * Format: date-time
       * @description Provider expiry (PROVIDER), capped at received_at + 24 h (PLATFORM_POLICY), or received_at + 15 min when the provider states no expiry (PLATFORM_POLICY).
       */
      expires_at: string;
      /** @enum {string} */
      expiry_source: 'PROVIDER' | 'PLATFORM_POLICY';
      /** @enum {string} */
      state: 'AVAILABLE' | 'EXPIRED';
    };
    /** @description One carrier quote option. Preserves the QTE-01/SEL-01 wire fields (service_code, total_fee_vnd, expires_at, sla_days). When the carrier adapter supplies FEAT-QTE-02 D2 fee breakdown data, normalized carries the full normalized breakdown, VAT state, SLA, pickup window, receipt time, expiry source and quote state; total_fee_vnd equals normalized.total_payable_vnd, expires_at equals normalized.expires_at, and sla_days mirrors normalized.sla.min_days/max_days. Legacy partial options without D2 breakdown omit normalized rather than inventing components, VAT, window or expiry. */
    LiveQuoteOption: {
      service_code: string;
      total_fee_vnd: number;
      /** Format: date-time */
      expires_at: string | null;
      /** @description The carrier's delivery promise in whole days; null when it states none. */
      sla_days: components['schemas']['QuoteSlaDays'] | null;
      normalized?: components['schemas']['NormalizedQuoteOption'];
    };
    /** @description min_days <= max_days. */
    QuoteSlaDays: {
      min_days: number;
      max_days: number;
    };
    LiveQuoteResult: {
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      /** @enum {string} */
      availability: 'AVAILABLE' | 'UNSUPPORTED' | 'UNKNOWN_ERROR' | 'ACCOUNT_ACTION_REQUIRED';
      /** @description Null when AVAILABLE. TIMEOUT, PROVIDER_ERROR, INVALID_RESPONSE, ADAPTER_UNAVAILABLE or ADDRESS_MAPPING_UNAVAILABLE (no carrier address mapping version is effective) for UNKNOWN_ERROR; for UNSUPPORTED, ORIGIN_ or DESTINATION_ followed by PROVINCE_NOT_MAPPED, DISTRICT_NOT_MAPPED or WARD_NOT_MAPPED when that level has no carrier identifier (FEAT-ADR-02 D10; the account was not asked), NO_MATCHING_SERVICE or the carrier reason. */
      reason_code: string | null;
      latency_ms: number;
      options: components['schemas']['LiveQuoteOption'][];
    };
    LiveQuoteResponse: {
      data: {
        results: components['schemas']['LiveQuoteResult'][];
        /** @description True when more than 25 accounts were eligible and only the first 25 were asked. */
        truncated: boolean;
      };
      meta: components['schemas']['Meta'];
    };
    ComparedQuoteOption: {
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      service_code: string;
      total_fee_vnd: number;
      sla_days: components['schemas']['QuoteSlaDays'] | null;
      /** Format: date-time */
      expires_at: string | null;
      /** @description Null when the option states no SLA. */
      balanced_score: number | null;
      badges: ('CHEAPEST' | 'FASTEST' | 'BALANCED')[];
      /** @description No carrier performance source is connected yet (see history). */
      historical_performance: null;
    };
    QuoteComparisonResponse: {
      data: {
        results: components['schemas']['LiveQuoteResult'][];
        truncated: boolean;
        /**
         * Format: date-time
         * @description Options expiring at or before this instant are left out of options.
         */
        compared_at: string;
        /** @description Bookable options in account creation and carrier order. */
        options: components['schemas']['ComparedQuoteOption'][];
        history: {
          /** @constant */
          available: false;
          /** @enum {string} */
          reason_code: 'PERFORMANCE_SOURCE_UNAVAILABLE';
        };
      };
      meta: components['schemas']['Meta'];
    };
    /** @description The live-quote route and parcel (LiveQuoteRequest without its filters) plus the chosen account and service. */
    QuoteSnapshotCaptureRequest: {
      /** Format: uuid */
      carrier_account_id: string;
      service_code: string;
      origin: components['schemas']['AdministrativeCodes'];
      destination: components['schemas']['AdministrativeCodes'];
      /** @description Dimensions are optional but must be given together. */
      parcel: {
        weight_gram: number;
        length_cm?: number;
        width_cm?: number;
        height_cm?: number;
        declared_value_vnd: number;
      };
      cod_amount_vnd: number;
    };
    QuoteSnapshotBody: {
      /** @description The exact text exchanged with the carrier; null without pii:unmask. */
      body: string | null;
      sha256: string;
    };
    QuoteSnapshot: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      order_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      service_code: string;
      request: components['schemas']['QuoteSnapshotBody'];
      response: components['schemas']['QuoteSnapshotBody'];
      /** @description The FEAT-QTE-02 normalized quote recomputed by the server (components, VAT, SLA, pickup window, expiry). */
      normalized: Record<string, never>;
      total_payable_vnd: number;
      fee_catalog_revision: string;
      adapter_version: string;
      /** Format: date-time */
      received_at: string;
      /** Format: date-time */
      expires_at: string;
      /** @enum {string} */
      expiry_source: 'PROVIDER' | 'PLATFORM_POLICY';
      /** Format: uuid */
      captured_by: string;
      /** Format: date-time */
      captured_at: string;
      /**
       * @description Both stored bodies re-hashed on this read; MISMATCH means the evidence is not trusted.
       * @enum {string}
       */
      integrity: 'VERIFIED' | 'MISMATCH';
    };
    QuoteSnapshotEnvelope: {
      data: components['schemas']['QuoteSnapshot'];
      meta: components['schemas']['Meta'];
    };
    /** @description The LiveQuoteRequest body plus an optional routing strategy and override. Without strategy the shop's enabled routing policy decides (FEAT-SEL-03 A2). */
    RoutingDecisionRequest: {
      origin: components['schemas']['AdministrativeCodes'];
      destination: components['schemas']['AdministrativeCodes'];
      /** @description Dimensions are optional but must be given together. */
      parcel: {
        weight_gram: number;
        length_cm?: number;
        width_cm?: number;
        height_cm?: number;
        declared_value_vnd: number;
      };
      cod_amount_vnd: number;
      service_codes?: string[];
      account_ids?: string[];
      strategy?: components['schemas']['RoutingStrategy'];
      override?: components['schemas']['RoutingOverride'] | null;
    };
    /** @enum {string} */
    RoutingStrategy: 'CHEAPEST' | 'FASTEST' | 'BALANCED';
    RoutingOverride: {
      /** Format: uuid */
      carrier_account_id: string;
      service_code: string;
    };
    RoutingOverrideOutcome: {
      /** Format: uuid */
      carrier_account_id: string;
      service_code: string;
      /** @enum {string} */
      status: 'APPLIED' | 'REJECTED';
      /**
       * @description OPTION_NOT_ELIGIBLE when the override names no AVAILABLE, unexpired option.
       * @enum {string|null}
       */
      reason_code: 'OPTION_NOT_ELIGIBLE' | null;
    };
    RoutingDecision: {
      strategy: components['schemas']['RoutingStrategy'];
      policy: components['schemas']['RoutingPolicyUsed'];
      weights: components['schemas']['RoutingWeightsUsed'];
      /**
       * @description POLICY when the selection holds the requested SEL-01 badge; FALLBACK when options are eligible but none holds it; OVERRIDE when an eligible override was applied; NONE when nothing is eligible.
       * @enum {string}
       */
      source: 'POLICY' | 'FALLBACK' | 'OVERRIDE' | 'NONE';
      selected: components['schemas']['ComparedQuoteOption'] | null;
      /** @description Every other eligible option, in the order a booking falls back to them. */
      fallback: components['schemas']['ComparedQuoteOption'][];
      override: components['schemas']['RoutingOverrideOutcome'] | null;
      /**
       * @description NO_ELIGIBLE_OPTION with source NONE; NO_BADGE_HOLDER with source FALLBACK; otherwise null.
       * @enum {string|null}
       */
      reason_code: 'NO_ELIGIBLE_OPTION' | 'NO_BADGE_HOLDER' | null;
    };
    /** @description REQUEST when the body named the strategy; SHOP when the shop's policy decided. */
    RoutingPolicyUsed: {
      /** @enum {string} */
      source: 'REQUEST' | 'SHOP';
      /** @description The routing policy version used; null for REQUEST. */
      version: number | null;
    };
    /** @description The recommendation weight version the BALANCED score used. Cost and speed are renormalised to 100 (50/50 when both are 0); reliability is not applied until a carrier performance source exists. */
    RoutingWeightsUsed: {
      /** Format: uuid */
      id: string | null;
      version: number;
      /** @enum {string} */
      source: 'DEFAULT' | 'SHOP';
      cost_weight: components['schemas']['RecommendationWeight'];
      speed_weight: components['schemas']['RecommendationWeight'];
      reliability_weight: components['schemas']['RecommendationWeight'];
      /** @enum {boolean} */
      reliability_applied: false;
    };
    RoutingPolicyInput: {
      /** @description The version last read; 0 when the shop still has the default policy. */
      expected_version: number;
      /** @description When true, a routing decision without strategy uses this policy. */
      enabled: boolean;
      strategy: components['schemas']['RoutingStrategy'];
    };
    RoutingPolicy: {
      /** Format: uuid */
      id: string | null;
      /** @description 0 for the default policy (disabled, BALANCED), which is never stored. */
      version: number;
      /** @enum {string} */
      source: 'DEFAULT' | 'SHOP';
      enabled: boolean;
      strategy: components['schemas']['RoutingStrategy'];
      /** Format: uuid */
      created_by: string | null;
      /** Format: date-time */
      created_at: string | null;
    };
    RoutingPolicyResponse: {
      data: components['schemas']['RoutingPolicy'];
      meta: components['schemas']['Meta'];
    };
    RoutingDecisionResponse: {
      data: {
        results: components['schemas']['LiveQuoteResult'][];
        truncated: boolean;
        /**
         * Format: date-time
         * @description Options expiring at or before this instant are not eligible.
         */
        compared_at: string;
        decision: components['schemas']['RoutingDecision'];
      };
      meta: components['schemas']['Meta'];
    };
    /** @enum {string} */
    CarrierCircuitState: 'CLOSED' | 'OPEN' | 'HALF_OPEN';
    CarrierCircuit: {
      capability: string;
      state: components['schemas']['CarrierCircuitState'];
      consecutive_failures: number;
      in_flight: number;
      retry_after_seconds: number | null;
    };
    CarrierAccountCircuits: {
      /** Format: uuid */
      carrier_account_id: string;
      carrier_code: string;
      state: components['schemas']['CarrierCircuitState'];
      circuits: components['schemas']['CarrierCircuit'][];
    };
    CarrierCircuitListResponse: {
      data: components['schemas']['CarrierAccountCircuits'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
    };
    CarrierConnectionTestResponse: {
      data: {
        /** Format: uuid */
        command_id: string;
        /** Format: uuid */
        resource_id: string;
        /**
         * @description PENDING only when replaying a test whose outcome was not recorded.
         * @enum {string}
         */
        status: 'PENDING' | 'SUCCEEDED' | 'FAILED';
        result: {
          /** @description Account state after the test (TESTING, ACTIVE or INVALID in A1). */
          account_status: string;
          /** Format: date-time */
          checked_at: string | null;
          latency_ms: number | null;
          /** @enum {string|null} */
          error_code:
            | 'CARRIER_AUTH_REQUIRED'
            | 'CARRIER_SHOP_NOT_GRANTED'
            | 'CARRIER_SHOP_UNVERIFIED'
            | 'CARRIER_RATE_LIMITED'
            | 'CARRIER_TIMEOUT'
            | 'CARRIER_UNAVAILABLE'
            | 'CARRIER_RESPONSE_INVALID'
            | null;
          /** @description Only what the probe exercised; no shipping capability is inferred. */
          capabilities: ('AUTHENTICATE' | 'SHOP_ACCESS')[];
        } | null;
      };
      meta: components['schemas']['Meta'];
    };
    RateContractDocumentInput: {
      /** Format: uuid */
      carrier_account_id: string;
      title: string;
      /** @description Contract version label, unique per carrier account. */
      version: string;
      /** Format: date */
      effective_from: string;
      /**
       * Format: date
       * @description Inclusive end date; not before effective_from.
       */
      effective_to?: string | null;
      file_name: string;
      /** @description PDF bytes, at most MAX_ATTACHMENT_SIZE_BYTES after decoding. */
      content_base64: string;
      checksum_sha256?: string;
    };
    RateContractDocument: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      carrier_account_id: string;
      title: string;
      version: string;
      /** Format: date */
      effective_from: string;
      /** Format: date */
      effective_to: string | null;
      /** @enum {string} */
      status: 'DRAFT';
      file: {
        file_name: string;
        /** @enum {string} */
        mime_type: 'application/pdf';
        size_bytes: number;
        checksum_sha256: string;
        /** @enum {string} */
        scan_status: 'HEURISTIC_PASSED';
      };
      /** Format: uuid */
      uploaded_by: string;
      /** Format: date-time */
      created_at: string;
    };
    RateContractDocumentResponse: {
      data: components['schemas']['RateContractDocument'];
      meta: components['schemas']['Meta'];
    };
    RateContractDocumentListResponse: {
      data: components['schemas']['RateContractDocument'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
    };
    SourceOrderInput: {
      /** @description Unique within the shop across all sources. */
      source_order_code: string;
      /**
       * Format: uuid
       * @description Active sender warehouse of the shop.
       */
      warehouse_id: string;
      /** Format: uuid */
      branch_id?: string | null;
      recipient: components['schemas']['SourceOrderRecipientInput'];
      address: components['schemas']['SourceOrderAddressInput'];
      items: components['schemas']['SourceOrderItemInput'][];
      expected_cod_vnd: number;
      fee_payer: components['schemas']['FeePayer'];
      /** @description FEAT-SRC-01 Slice A1 accepts exactly one parcel. */
      parcels: components['schemas']['ParcelInput'][];
      note?: string | null;
    };
    /** @description One order as an OMS sends it (FEAT-SRC-02): the SourceOrderInput fields without address.canonical. No user confirmed a candidate, so a row that carries the field, even as null, is refused (FEAT-ADR-01 D12.5). */
    IngestedOrderInput: {
      /** @description Unique within the shop across all sources. */
      source_order_code: string;
      /**
       * Format: uuid
       * @description Active sender warehouse of the shop.
       */
      warehouse_id: string;
      /** Format: uuid */
      branch_id?: string | null;
      recipient: {
        name: string;
        /** @description Vietnamese number with a 0 or +84 prefix. Spaces, dots and dashes are removed. */
        phone: string;
      };
      /** @description Text is stored as entered; an ingested order stores no canonical codes. */
      address: {
        line1: string;
        province: string;
        district: string;
        ward: string;
      };
      items: components['schemas']['SourceOrderItemInput'][];
      expected_cod_vnd: number;
      fee_payer: components['schemas']['FeePayer'];
      /** @description FEAT-SRC-01 Slice A1 accepts exactly one parcel. */
      parcels: components['schemas']['ParcelInput'][];
      note?: string | null;
    };
    /** @description FEAT-SRC-03 Slice A2. The SourceOrderInput fields plus the prohibited-goods acknowledgement, which must be the JSON value true. Absent, false or any other value is a 400 VALIDATION_ERROR whose fields include prohibited_goods_acknowledged with code PROHIBITED_GOODS_ACK_REQUIRED, reported together with every other field error, including a missing sender warehouse or branch (NOT_FOUND); nothing is stored. */
    SourceOrderCreateInput: {
      /** @description Unique within the shop across all sources. */
      source_order_code: string;
      /**
       * Format: uuid
       * @description Active sender warehouse of the shop.
       */
      warehouse_id: string;
      /** Format: uuid */
      branch_id?: string | null;
      recipient: components['schemas']['SourceOrderRecipientInput'];
      address: components['schemas']['SourceOrderAddressInput'];
      items: components['schemas']['SourceOrderItemInput'][];
      expected_cod_vnd: number;
      fee_payer: components['schemas']['FeePayer'];
      parcels: components['schemas']['ParcelInput'][];
      note?: string | null;
      /**
       * @description The operator declares the items are not prohibited goods; stored with user and time.
       * @constant
       */
      prohibited_goods_acknowledged: true;
    };
    /** @description FEAT-SRC-01 A3. The SourceOrderCreateInput fields plus `version`, the order version the edit started from. Exactly one parcel, as on create. */
    SourceOrderUpdateInput: {
      /** @description The version returned by the read the edit started from. */
      version: number;
      /** @description Unique within the shop across all sources. */
      source_order_code: string;
      /**
       * Format: uuid
       * @description Active sender warehouse of the shop.
       */
      warehouse_id: string;
      /** Format: uuid */
      branch_id?: string | null;
      recipient: components['schemas']['SourceOrderRecipientInput'];
      address: components['schemas']['SourceOrderAddressInput'];
      items: components['schemas']['SourceOrderItemInput'][];
      expected_cod_vnd: number;
      fee_payer: components['schemas']['FeePayer'];
      parcels: components['schemas']['ParcelInput'][];
      note?: string | null;
      /**
       * @description Given again on every edit; stored with the editor and time.
       * @constant
       */
      prohibited_goods_acknowledged: true;
    };
    /** @description 409 on order edit; current_version is present on VERSION_CONFLICT when it was read. */
    SourceOrderVersionConflictError: components['schemas']['ErrorResponse'] & {
      error: {
        current_version?: number;
      };
    };
    SourceOrderRecipientInput: {
      name: string;
      /** @description Vietnamese number with a 0 or +84 prefix. Spaces, dots and dashes are removed. */
      phone: string;
    };
    /** @description Text is stored as entered; canonical codes are decided on save (FEAT-ADR-01 A2). */
    SourceOrderAddressInput: {
      canonical?: components['schemas']['CanonicalAddressChoice'];
      line1: string;
      province: string;
      district: string;
      ward: string;
    };
    /** @enum {string} */
    FeePayer: 'SHOP' | 'RECIPIENT' | 'OTHER';
    SourceOrderItemInput: {
      name: string;
      sku?: string | null;
      quantity: number;
    };
    /** @description Give all three dimensions or none. */
    ParcelInput: {
      weight_gram: number;
      length_cm?: number;
      width_cm?: number;
      height_cm?: number;
      declared_value_vnd: number;
    };
    /** @description The SourceOrderInput fields plus the acknowledgement. The shape is not refused with a 400: a missing, invalid or unsupported field comes back as a blocking issue instead. */
    OrderValidationInput: {
      /** @description Any JSON value is accepted. Only the JSON value true acknowledges that the items are not prohibited goods; absent, false, "true", 1 or any other value returns HTTP 200 with a blocking PROHIBITED_GOODS_ACK_REQUIRED issue. */
      prohibited_goods_acknowledged?: unknown;
    } & {
      [key: string]: unknown;
    };
    OrderValidationIssue: {
      /** @description Field path such as recipient.phone or parcels[0]. Never the submitted value. */
      field: string;
      /** @description REQUIRED, INVALID, NOT_FOUND, PROHIBITED_GOODS_ACK_REQUIRED, DUPLICATE_ORDER_CODE, CONFIRMATION_REQUIRED, NOT_A_CANDIDATE or REFERENCE_CHANGED (FEAT-ADR-01 A2) when blocking; DIMENSIONS_MISSING or POSSIBLE_DUPLICATE (on recipient.phone) as a warning. */
      code: string;
      message: string;
    };
    OrderValidation: {
      /** @description True when blocking is empty. Warnings never block. */
      valid: boolean;
      blocking: components['schemas']['OrderValidationIssue'][];
      warnings: components['schemas']['OrderValidationIssue'][];
    };
    OrderValidationEnvelope: {
      data: components['schemas']['OrderValidation'];
      meta: components['schemas']['Meta'];
    };
    SourceOrderEnvelope: {
      data: components['schemas']['SourceOrder'];
      meta: {
        correlation_id: string;
      };
    };
    SourceOrder: {
      /** Format: uuid */
      id: string;
      /** @description MANUAL for orders created here. Imported orders keep their source. */
      source_system: string;
      /** @description FEAT-SHP-06 D15. The canonical shipping status a Ship Dễ command last synced to this order; null when none has. A carrier-confirmed cancel of the order's last live shipment writes CANCELLED; a waybill linked to the order afterwards clears it. */
      shipping_status: components['schemas']['ShipmentStatus'] | null;
      /**
       * Format: date-time
       * @description When shipping_status was synced; null with it.
       */
      shipping_status_at: string | null;
      source_order_code: string;
      warehouse_id: string | null;
      branch_id: string | null;
      recipient: {
        name: string;
        /** @description Masked unless the reader holds pii:unmask. */
        phone: string;
      };
      address: {
        /** @description Canonical codes stored on save with the reference version they come from; null when the text matched nothing or only the built-in seed was active. Never rewritten when another reference version is activated. */
        canonical: components['schemas']['CanonicalAddressChoice'] | null;
        /** @description Three asterisks unless the reader holds pii:unmask. */
        line1: string;
        province: string;
        district: string | null;
        ward: string | null;
      };
      items: components['schemas']['SourceOrderItem'][];
      parcels: components['schemas']['SourceOrderParcel'][];
      expected_cod_vnd: number;
      /** @enum {string|null} */
      fee_payer: 'SHOP' | 'RECIPIENT' | 'OTHER' | null;
      note: string | null;
      created_by: string | null;
      /** Format: date-time */
      created_at: string;
      /** @description Optimistic version; an edit sends it back (FEAT-SRC-01 A3). */
      version: number;
      pii_masked: boolean;
    };
    SourceOrderListResponse: {
      data: components['schemas']['SourceOrderSummary'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
        /** @description True when a later page holds at least one more order. */
        has_more: boolean;
      };
    };
    SourceOrderSummary: {
      /** Format: uuid */
      id: string;
      source_system: string;
      source_order_code: string;
      warehouse_id: string | null;
      branch_id: string | null;
      recipient: {
        name: string;
        /** @description Masked unless the reader holds pii:unmask. */
        phone: string;
      };
      province: string;
      district: string | null;
      ward: string | null;
      expected_cod_vnd: number;
      /** @enum {string|null} */
      fee_payer: 'SHOP' | 'RECIPIENT' | 'OTHER' | null;
      /** Format: date-time */
      created_at: string;
      pii_masked: boolean;
    };
    SourceOrderItem: {
      line_no: number;
      name: string;
      sku: string | null;
      quantity: number;
    };
    SourceOrderParcel: {
      sequence_no: number;
      weight_gram: number;
      length_cm: number | null;
      width_cm: number | null;
      height_cm: number | null;
      declared_value_vnd: number;
    };
    /** @description Editable draft content. Dimensions are sent all three together or all null. */
    ShipmentDraftContent: {
      weight_gram?: number;
      length_cm?: number | null;
      width_cm?: number | null;
      height_cm?: number | null;
      declared_value_vnd?: number;
      cod_vnd?: number;
      /** @enum {string} */
      fee_payer?: 'SHOP' | 'RECIPIENT' | 'OTHER';
      note?: string | null;
    };
    ShipmentDraftCreateInput: components['schemas']['ShipmentDraftContent'] & {
      /** Format: uuid */
      source_order_id: string;
    };
    /** @description The version the edit started from and at least one content field (dimensions all three together). */
    ShipmentDraftUpdateInput: components['schemas']['ShipmentDraftContent'] & {
      /** @description The version the edit started from. */
      version: number;
    } & (
        | {
            weight_gram: number;
          }
        | {
            length_cm: number | null;
            width_cm: number | null;
            height_cm: number | null;
          }
        | {
            declared_value_vnd: number;
          }
        | {
            cod_vnd: number;
          }
        | {
            fee_payer: string;
          }
        | {
            note: string | null;
          }
      );
    ReturnScanInput: {
      /** @description Waybill as scanned; visible ASCII without spaces, matched upper-case. */
      waybill: string;
      /**
       * Format: date-time
       * @description When the device read the label (offline queue), RFC 3339 with an offset; within 30 days before and 5 minutes after the server time.
       */
      device_scanned_at?: string;
    };
    ReturnScanReceipt: {
      /**
       * Format: uuid
       * @description The return record that holds the receipt.
       */
      id: string;
      /** Format: uuid */
      shipment_id: string;
      /** Format: uuid */
      order_id: string;
      waybill: string;
      carrier_code: string;
      /** @enum {string} */
      status: 'SCANNED';
      /**
       * Format: date-time
       * @description Server time of the scan that created the receipt.
       */
      received_at: string;
      /**
       * Format: uuid
       * @description User who scanned the parcel.
       */
      received_by: string;
      /**
       * Format: date-time
       * @description The device's own scan time in UTC as the offline queue reported it, or null.
       */
      device_scanned_at: string | null;
    };
    ReturnScanReceiptEnvelope: {
      data: components['schemas']['ReturnScanReceipt'];
      meta: components['schemas']['Meta'];
    };
    /** @description 409 on scan. RETURN_ALREADY_RECEIVED carries the receipt_id of the existing receipt. */
    ReturnScanConflictError: components['schemas']['ErrorResponse'] & {
      error: {
        /** Format: uuid */
        receipt_id?: string;
      };
    };
    ReturnConditionInput: {
      /**
       * @description Outer packaging.
       * @enum {string}
       */
      package: 'INTACT' | 'DAMAGED';
      /**
       * @description Seal or tamper tape; NONE when the parcel carries no seal.
       * @enum {string}
       */
      seal: 'INTACT' | 'BROKEN' | 'NONE';
      /**
       * @description Whether the goods inside are the goods shipped.
       * @enum {string}
       */
      item: 'MATCHES' | 'WRONG_ITEM' | 'EMPTY';
      /** @description Units counted in the parcel; 0 exactly when item is EMPTY. */
      received_quantity: number;
      /**
       * @description Damage to the goods themselves.
       * @enum {string}
       */
      damage: 'NONE' | 'MINOR' | 'MAJOR';
    };
    ReturnConditionChecklist: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      receipt_id: string;
      /** Format: uuid */
      shipment_id: string;
      waybill: string;
      /** @enum {string} */
      package: 'INTACT' | 'DAMAGED';
      /** @enum {string} */
      seal: 'INTACT' | 'BROKEN' | 'NONE';
      /** @enum {string} */
      item: 'MATCHES' | 'WRONG_ITEM' | 'EMPTY';
      /** @enum {string} */
      damage: 'NONE' | 'MINOR' | 'MAJOR';
      quantity: {
        received: number;
        /** @description Order item count when the order shipped as one parcel; null when unknown. */
        expected: number | null;
        /** @enum {string} */
        result: 'MATCH' | 'SHORT' | 'OVER' | 'UNVERIFIED';
      };
      /** @enum {string} */
      outcome: 'OK' | 'ISSUE';
      issues: (
        | 'PACKAGE_DAMAGED'
        | 'SEAL_BROKEN'
        | 'WRONG_ITEM'
        | 'EMPTY_PARCEL'
        | 'QUANTITY_SHORT'
        | 'QUANTITY_OVER'
        | 'GOODS_DAMAGED'
      )[];
      /**
       * Format: date-time
       * @description Server time the checklist was recorded.
       */
      checked_at: string;
      /**
       * Format: uuid
       * @description User who recorded the checklist.
       */
      checked_by: string;
    };
    ReturnConditionChecklistEnvelope: {
      data: components['schemas']['ReturnConditionChecklist'];
      meta: components['schemas']['Meta'];
    };
    ReturnConditionCorrectionInput: {
      /** @enum {string} */
      package: 'INTACT' | 'DAMAGED';
      /** @enum {string} */
      seal: 'INTACT' | 'BROKEN' | 'NONE';
      /** @enum {string} */
      item: 'MATCHES' | 'WRONG_ITEM' | 'EMPTY';
      received_quantity: number;
      /** @enum {string} */
      damage: 'NONE' | 'MINOR' | 'MAJOR';
      /**
       * @description Why the checklist is corrected; no free text.
       * @enum {string}
       */
      reason: 'MISCOUNTED' | 'MISREAD' | 'FOUND_LATER';
      /** @description The current revision of the checklist being corrected. */
      revision: number;
    };
    ReturnConditionCorrection: {
      /** @description The revision this correction produced. */
      revision: number;
      /** @enum {string} */
      reason: 'MISCOUNTED' | 'MISREAD' | 'FOUND_LATER';
      /** @description The answers and outcome this correction replaced. */
      previous: {
        /** @enum {string} */
        package: 'INTACT' | 'DAMAGED';
        /** @enum {string} */
        seal: 'INTACT' | 'BROKEN' | 'NONE';
        /** @enum {string} */
        item: 'MATCHES' | 'WRONG_ITEM' | 'EMPTY';
        received_quantity: number;
        /** @enum {string} */
        damage: 'NONE' | 'MINOR' | 'MAJOR';
        /** @enum {string} */
        outcome: 'OK' | 'ISSUE';
      };
      /** Format: date-time */
      corrected_at: string;
      /** Format: uuid */
      corrected_by: string;
    };
    ReturnConditionRecord: {
      checklist: components['schemas']['ReturnConditionChecklist'];
      /** @description 1 until the first correction. */
      revision: number;
      /**
       * Format: date-time
       * @description Server time of the last correction; null when never corrected.
       */
      corrected_at: string | null;
      /**
       * Format: uuid
       * @description User who last corrected the checklist; null when never corrected.
       */
      corrected_by: string | null;
      /** @description Every correction, oldest first. */
      corrections: components['schemas']['ReturnConditionCorrection'][];
    };
    ReturnConditionRecordEnvelope: {
      data: components['schemas']['ReturnConditionRecord'];
      meta: components['schemas']['Meta'];
    };
    /** @description 409 on recordReturnCondition and correctReturnCondition. CONDITION_ALREADY_RECORDED and CONDITION_REVISION_STALE carry the check_id. */
    ReturnConditionConflictError: components['schemas']['ErrorResponse'] & {
      error: {
        /** Format: uuid */
        check_id?: string;
      };
    };
    /** @description 409 on create. SHIPMENT_DRAFT_EXISTS carries draft_id when the open draft is known. */
    ShipmentDraftExistsError: components['schemas']['ErrorResponse'] & {
      error: {
        /** Format: uuid */
        draft_id?: string;
      };
    };
    ExceptionAssignmentInput: {
      /** Format: uuid */
      assignee_user_id: string;
      version: number;
    };
    ExceptionAssignment: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      status:
        | 'OPEN'
        | 'ASSIGNED'
        | 'CONTACTING'
        | 'WAITING_CUSTOMER'
        | 'REATTEMPT_REQUESTED'
        | 'WAITING_REATTEMPT'
        | 'RESCUED'
        | 'RETURNING'
        | 'RETURNED'
        | 'UNRESOLVED';
      /** Format: uuid */
      assigned_to: string | null;
      version: number;
      /** Format: date-time */
      updated_at: string;
    };
    ExceptionAssignmentResponse: {
      data: components['schemas']['ExceptionAssignment'];
      meta: components['schemas']['Meta'];
    };
    /** @description 409 CASE_CLOSED, or VERSION_CONFLICT with the case version read in the same snapshot. */
    ExceptionAssignmentConflictError: components['schemas']['ErrorResponse'] & {
      error: {
        current_version?: number;
      };
    };
    /** @description 409 VERSION_CONFLICT on update, with the draft's current version when it was read. */
    ShipmentDraftVersionConflictError: components['schemas']['ErrorResponse'] & {
      error: {
        current_version?: number;
      };
    };
    ShipmentWaybillLinkInput: {
      /** @description The draft version the waybill was booked from. */
      version: number;
      /** Format: uuid */
      carrier_account_id: string;
      /** @description The carrier's waybill code; not trimmed, stored upper-case. */
      waybill_code: string;
      /**
       * @description Booked in the carrier's portal, or by hand (phone, counter, paper).
       * @enum {string}
       */
      source: 'CARRIER_PORTAL' | 'MANUAL';
    };
    ShipmentWaybillLinkEnvelope: {
      data: components['schemas']['ShipmentWaybillLink'];
      meta: components['schemas']['Meta'];
    };
    ShipmentWaybillLink: {
      /** Format: uuid */
      shipment_id: string;
      /** Format: uuid */
      draft_id: string;
      /** Format: uuid */
      source_order_id: string;
      /** @enum {string} */
      status: 'CREATED';
      draft_version: number;
      /** Format: uuid */
      carrier_account_id: string;
      carrier_code: components['schemas']['CarrierCode'];
      waybill_code: string;
      /** @enum {string} */
      source: 'CARRIER_PORTAL' | 'MANUAL';
      /** Format: uuid */
      linked_by: string;
      /** Format: date-time */
      linked_at: string;
    };
    ShipmentCreateInput: {
      /** @description The draft version being booked; it must be the current one. */
      version: number;
      /** Format: uuid */
      carrier_account_id: string;
    };
    ShipmentCreateSettleInput: {
      /** @description The command attempt being settled; it must be the current one. */
      attempt: number;
      /** @enum {string} */
      outcome: 'CREATED' | 'NOT_CREATED';
      /** @description The carrier's waybill; required for CREATED, absent or null for NOT_CREATED. */
      waybill_code?: string | null;
    };
    ShipmentBulkCreateInput: {
      /** @description Each draft at most once. */
      rows: components['schemas']['ShipmentBulkCreateRowInput'][];
    };
    ShipmentBulkCreateRowInput: {
      /** Format: uuid */
      draft_id: string;
      /** @description The draft version being booked; it must be the current one. */
      version: number;
      /** Format: uuid */
      carrier_account_id: string;
    };
    ShipmentBulkCreateEnvelope: {
      data: components['schemas']['ShipmentBulkCreateResult'];
      meta: components['schemas']['Meta'];
    };
    ShipmentBulkCreateResult: {
      /** Format: uuid */
      batch_id: string;
      summary: components['schemas']['ShipmentBulkCreateSummary'];
      rows: components['schemas']['ShipmentBulkCreateRow'][];
    };
    /** @description Every row is counted exactly once; the counts add up to total. */
    ShipmentBulkCreateSummary: {
      total: number;
      created: number;
      create_failed: number;
      outcome_unknown: number;
      creating: number;
      rejected: number;
      not_confirmed: number;
    };
    ShipmentBulkCreateRow:
      | {
          index: number;
          /** Format: uuid */
          draft_id: string;
          /** @enum {string} */
          outcome: 'COMMAND';
          command: components['schemas']['ShipmentCreateCommand'];
          error: null;
        }
      | {
          index: number;
          /** Format: uuid */
          draft_id: string;
          /** @enum {string} */
          outcome: 'REJECTED' | 'NOT_CONFIRMED';
          command: null;
          error: components['schemas']['ShipmentBulkCreateRowError'];
        };
    ShipmentBulkCreateRowError: {
      /** @description The HTTP status the single create command would have answered. */
      status: number;
      /** @description The single create command's error code (e.g. VERSION_CONFLICT, SHIPMENT_CREATE_EXISTS, RESOURCE_NOT_FOUND, SCOPE_FORBIDDEN, VALIDATION_ERROR with ACCOUNT_NOT_USABLE, CARRIER_UNSUPPORTED, CARRIER_UNAVAILABLE), or ROW_NOT_CONFIRMED. */
      code: string;
      message: string;
      retryable: boolean;
      next_action: string | null;
      fields: {
        field: string;
        code: string;
      }[];
      /** @description The draft's current version on VERSION_CONFLICT when it was read. */
      current_version: number | null;
    };
    ShipmentBulkCreateJobInput: {
      /** @description Each draft at most once. */
      rows: components['schemas']['ShipmentBulkCreateRowInput'][];
    };
    ShipmentBulkCreateJobEnvelope: {
      data: components['schemas']['ShipmentBulkCreateJob'];
      meta: components['schemas']['Meta'];
    };
    ShipmentBulkCreateJob: {
      /** Format: uuid */
      job_id: string;
      /**
       * @description STALLED is a running job with no progress for 120 seconds.
       * @enum {string}
       */
      status: 'RUNNING' | 'STALLED' | 'COMPLETED';
      /**
       * @description POLL while running; REPEAT_BATCH when stalled or finished with NOT_CONFIRMED rows (repeat the start request with the same key and rows); null when every row is answered.
       * @enum {string|null}
       */
      next_action: 'POLL' | 'REPEAT_BATCH' | null;
      progress: {
        processed: number;
        total: number;
      };
      /** @description Counts of the rows answered so far; null before the first row is answered. */
      summary: components['schemas']['ShipmentBulkCreateSummary'] | null;
      /** @description The stored answer of every row answered so far, in row order. */
      rows: components['schemas']['ShipmentBulkCreateRow'][];
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      completed_at: string | null;
    };
    ShipmentCreateCommandEnvelope: {
      data: components['schemas']['ShipmentCreateCommand'];
      meta: components['schemas']['Meta'];
    };
    ShipmentCreateCommand: {
      /** Format: uuid */
      command_id: string;
      /** Format: uuid */
      draft_id: string;
      draft_version: number;
      /** Format: uuid */
      carrier_account_id: string;
      /** @description Sent to the carrier on every attempt; the key for lookup by client reference. */
      client_reference: string;
      /** @enum {string} */
      status: 'CREATING' | 'CREATED' | 'CREATE_FAILED' | 'CREATE_OUTCOME_UNKNOWN';
      attempt: number;
      /** @description The carrier waybill; set exactly when status is CREATED. */
      waybill_code: string | null;
      /**
       * Format: uuid
       * @description The shipment written when the command became CREATED (A2); null before, and when the shop already had a shipment with that tracking code.
       */
      shipment_id?: string | null;
      /**
       * @description CONFIRMED_NOT_CREATED when a person settled it as not created (A2).
       * @enum {string|null}
       */
      failure_code:
        | 'CARRIER_REJECTED'
        | 'CARRIER_AUTH_REQUIRED'
        | 'CARRIER_UNSUPPORTED'
        | 'CARRIER_UNAVAILABLE'
        | 'CONFIRMED_NOT_CREATED'
        | null;
      /**
       * @description WAIT_FOR_RESULT while an attempt runs; REMOTE_RECONCILIATION when the outcome is unknown and repeating the request (same key and body) reconciles it; MANUAL_RECONCILIATION when only a person can settle it; CREATE_NEW_DRAFT after a failure; null when created.
       * @enum {string|null}
       */
      next_action:
        | 'WAIT_FOR_RESULT'
        | 'REMOTE_RECONCILIATION'
        | 'MANUAL_RECONCILIATION'
        | 'CREATE_NEW_DRAFT'
        | null;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
    };
    /** @description The version the update starts from, at least one content field (dimensions all three together) and, for a price-affecting change, confirm_requote true. */
    ShipmentUpdateInput: components['schemas']['ShipmentDraftContent'] & {
      /** @description The shipment's current content version. */
      version: number;
      /** @description The operator accepts that the fee is recomputed for a price-affecting change. */
      confirm_requote?: boolean;
    };
    /** @description 409 on a shipment update, with the facts the code names. */
    ShipmentUpdateConflictError: components['schemas']['ErrorResponse'] & {
      error: {
        current_version?: number;
        price_affecting_fields?: (
          | 'weight_gram'
          | 'length_cm'
          | 'width_cm'
          | 'height_cm'
          | 'declared_value_vnd'
          | 'cod_vnd'
          | 'fee_payer'
        )[];
      };
    };
    ShipmentUpdateCommandEnvelope: {
      data: components['schemas']['ShipmentUpdateCommand'];
      meta: components['schemas']['Meta'];
    };
    ShipmentUpdateCommand: {
      /** Format: uuid */
      command_id: string;
      /** Format: uuid */
      draft_id: string;
      base_version: number;
      /** @description The content version this update writes; current only once status is UPDATED. */
      new_version: number;
      /** @enum {string} */
      status: 'UPDATING' | 'UPDATED' | 'UPDATE_FAILED' | 'UPDATE_OUTCOME_UNKNOWN';
      changed_fields: (
        | 'weight_gram'
        | 'length_cm'
        | 'width_cm'
        | 'height_cm'
        | 'declared_value_vnd'
        | 'cod_vnd'
        | 'fee_payer'
        | 'note'
      )[];
      price_affecting: boolean;
      /**
       * @description NOT_NEEDED for a note-only change; PENDING until a price-affecting update is applied; REQUOTED when the carrier returned the new fee; REQUOTE_REQUIRED when it did not.
       * @enum {string}
       */
      requote_status: 'NOT_NEEDED' | 'PENDING' | 'REQUOTED' | 'REQUOTE_REQUIRED';
      /** @description The carrier's recomputed total fee in integer VND, when requote_status is REQUOTED. */
      fee_vnd: number | null;
      /**
       * @description UPDATE_NOT_APPLIED (A2) when the background lookup found the carrier still showing the old values after the reconcile window.
       * @enum {string|null}
       */
      failure_code:
        | 'CARRIER_REJECTED'
        | 'CARRIER_AUTH_REQUIRED'
        | 'CARRIER_UNSUPPORTED'
        | 'CARRIER_UNAVAILABLE'
        | 'UPDATE_NOT_APPLIED'
        | null;
      /**
       * @description WAIT_FOR_RESULT while the call runs; REMOTE_RECONCILIATION when the outcome is unknown (or the call was abandoned) and the background lookup will settle it from the carrier's state; MANUAL_RECONCILIATION when only a person can settle it; REQUOTE when the applied update needs a new quote; else null.
       * @enum {string|null}
       */
      next_action:
        | 'WAIT_FOR_RESULT'
        | 'REMOTE_RECONCILIATION'
        | 'MANUAL_RECONCILIATION'
        | 'REQUOTE'
        | null;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
    };
    ShipmentDraftEnvelope: {
      data: components['schemas']['ShipmentDraft'];
      meta: components['schemas']['Meta'];
    };
    ShipmentDraft: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      source_order_id: string;
      /**
       * @description ST-SHIPMENT state; the draft is editable only in DRAFT. DISCARDED is final.
       * @enum {string}
       */
      status:
        | 'DRAFT'
        | 'CREATING'
        | 'CREATED'
        | 'CREATE_FAILED'
        | 'CREATE_OUTCOME_UNKNOWN'
        | 'DISCARDED';
      version: number;
      weight_gram: number;
      length_cm: number | null;
      width_cm: number | null;
      height_cm: number | null;
      declared_value_vnd: number;
      cod_vnd: number;
      /** @enum {string} */
      fee_payer: 'SHOP' | 'RECIPIENT' | 'OTHER';
      note: string | null;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
      /** Format: uuid */
      updated_by: string;
      /** Format: date-time */
      updated_at: string;
    };
    PickupRequestCreateInput: {
      shipment_ids: string[];
      /**
       * Format: date
       * @description Pickup date in Vietnam (UTC+7), today to today + 6
       */
      pickup_date: string;
      /**
       * @description MORNING 08:00-12:00, AFTERNOON 13:00-17:00, EVENING 18:00-21:00 Vietnam time
       * @enum {string}
       */
      shift: 'MORNING' | 'AFTERNOON' | 'EVENING';
    };
    PickupRequestEnvelope: {
      data: components['schemas']['PickupRequest'];
      meta: components['schemas']['Meta'];
    };
    PickupRequestListEnvelope: {
      data: components['schemas']['PickupRequest'][];
      meta: {
        correlation_id: string;
        /** @description Pass as cursor for the next page; null on the last page. */
        next_cursor: string | null;
      };
    };
    PickupRequest: {
      /** Format: uuid */
      id: string;
      /**
       * @description REQUESTED until a handover is recorded (HANDED_OVER) or the request is cancelled (CANCELLED); both are final. shipment_ids keeps every shipment the request held.
       * @enum {string}
       */
      status: 'REQUESTED' | 'HANDED_OVER' | 'CANCELLED';
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      /** Format: uuid */
      warehouse_id: string;
      /** Format: date */
      pickup_date: string;
      /** @enum {string} */
      shift: 'MORNING' | 'AFTERNOON' | 'EVENING';
      /** Format: date-time */
      window_start: string;
      /** Format: date-time */
      window_end: string;
      shipment_ids: string[];
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      cancelled_at: string | null;
      /** Format: uuid */
      cancelled_by: string | null;
    };
    PickupHandoverCreateInput: {
      /** @description The request's shipments the courier took; an empty list records that none were taken */
      handed_over_shipment_ids: string[];
    };
    PickupHandoverEnvelope: {
      data: components['schemas']['PickupHandover'];
      meta: components['schemas']['Meta'];
    };
    PickupHandover: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      pickup_request_id: string;
      /**
       * @description COMPLETE when every expected shipment was handed over
       * @enum {string}
       */
      status: 'COMPLETE' | 'PARTIAL';
      expected_count: number;
      handed_over_count: number;
      missing_count: number;
      /** @description Every expected shipment, sorted by id */
      items: components['schemas']['PickupHandoverItem'][];
      /** Format: uuid */
      recorded_by: string;
      /** Format: date-time */
      recorded_at: string;
    };
    PickupHandoverItem: {
      /** Format: uuid */
      shipment_id: string;
      /** @enum {string} */
      outcome: 'HANDED_OVER' | 'MISSING';
    };
    ShipmentDraftDiscardInput: {
      /** @description The version the operator saw when choosing to discard. */
      version: number;
    };
    ShipmentDraftListResponse: {
      data: components['schemas']['ShipmentDraft'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
        total: number;
      };
    };
    /** @description One saved version of a draft with its full content, author and time. */
    ShipmentDraftVersion: {
      version: number;
      weight_gram: number;
      length_cm: number | null;
      width_cm: number | null;
      height_cm: number | null;
      declared_value_vnd: number;
      cod_vnd: number;
      /** @enum {string} */
      fee_payer: 'SHOP' | 'RECIPIENT' | 'OTHER';
      note: string | null;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
    };
    ShipmentDraftVersionListResponse: {
      data: components['schemas']['ShipmentDraftVersion'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
        /** @description Number of saved versions of the draft. */
        total: number;
        /** @description The version the draft currently points to (the newest). */
        current_version: number;
      };
    };
    ShipmentRecoveryEnvelope: {
      data: components['schemas']['ShipmentRecoveryPlan'];
      meta: {
        correlation_id: string;
      };
    };
    ShipmentRecoveryPlan: {
      /** Format: uuid */
      draft_id: string;
      draft_version: number;
      /**
       * Format: date
       * @description Evidence date of the carrier capability matrix behind MANUAL_ONLY.
       */
      evidence_date: string;
      /** @description True when an input is missing or no account is CHECKABLE. */
      no_option: boolean;
      /** @description Recovery actions in this fixed order, each at most once. */
      actions: (
        | 'EDIT_INPUT'
        | 'CONNECT_CARRIER'
        | 'RETRY'
        | 'FIX_CONNECTION'
        | 'CHECK_OPTIONS'
        | 'KEEP_DRAFT'
        | 'MANUAL_CARRIER'
      )[];
      /** @description Whether the caller has write scope over the source order. */
      editable: boolean;
      input_issues: components['schemas']['ShipmentRecoveryIssue'][];
      accounts: components['schemas']['ShipmentRecoveryAccount'][];
    };
    ShipmentRecoveryIssue: {
      /** @enum {string} */
      field: 'sender_warehouse' | 'recipient_province' | 'recipient_district' | 'recipient_ward';
      /** @enum {string} */
      code: 'REQUIRED';
    };
    ShipmentRecoveryAccount: {
      /** Format: uuid */
      account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      /**
       * @description UNKNOWN_ERROR is a temporary outage and is never reported as unsupported. UNSUPPORTED and INPUT_REQUIRED (A2) are the FEAT-AVL-01 answers of every service of the account.
       * @enum {string}
       */
      outcome:
        | 'CHECKABLE'
        | 'UNKNOWN_ERROR'
        | 'ACCOUNT_ACTION_REQUIRED'
        | 'MANUAL_ONLY'
        | 'UNSUPPORTED'
        | 'INPUT_REQUIRED';
      /** @enum {string|null} */
      reason:
        | 'TEMPORARILY_UNAVAILABLE'
        | 'ACCOUNT_NOT_VERIFIED'
        | 'ACCOUNT_INACTIVE'
        | 'PARTNER_CONFIRMATION_REQUIRED'
        | 'UNVERIFIED'
        | 'OBSERVE_ONLY'
        | 'ADDRESS_LEVEL_REQUIRED'
        | 'ROUTE_NOT_SERVED'
        | 'WEIGHT_LIMIT_EXCEEDED'
        | 'SIZE_LIMIT_EXCEEDED'
        | 'COD_LIMIT_EXCEEDED'
        | 'GOODS_PROHIBITED'
        | 'GOODS_NOT_ALLOWED_FOR_SERVICE'
        | 'CARRIER_REJECTED'
        | null;
      /** @description In this fixed order, each at most once. */
      actions: ('EDIT_INPUT' | 'RETRY' | 'FIX_CONNECTION' | 'MANUAL_CARRIER')[];
    };
    ShipmentCarrierSwitchEnvelope: {
      data: components['schemas']['ShipmentCarrierSwitchPlan'];
      meta: {
        correlation_id: string;
      };
    };
    ShipmentCarrierSwitchPlan: {
      /** Format: uuid */
      shipment_id: string;
      shipment_version: number;
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      status: components['schemas']['ShipmentStatus'];
      /** @enum {string} */
      stage: 'BEFORE_PICKUP' | 'AFTER_PICKUP' | 'CLOSED';
      switchable: boolean;
      /** @enum {string|null} */
      blocked_reason:
        | 'SHIPMENT_CLOSED'
        | 'AFTER_PICKUP'
        | 'SCOPE_READ_ONLY'
        | 'NO_USABLE_ACCOUNT'
        | null;
      accounts: components['schemas']['ShipmentCarrierSwitchAccount'][];
    };
    ShipmentCarrierSwitchAccount: {
      /** Format: uuid */
      account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      /** @enum {string} */
      outcome: 'READY' | 'ACCOUNT_NOT_USABLE' | 'CARRIER_UNSUPPORTED' | 'CARRIER_UNAVAILABLE';
    };
    OrderIngestionInput: {
      source_system: components['schemas']['IngestSourceSystem'];
      orders: components['schemas']['OrderIngestionRowInput'][];
    };
    OrderFileIngestionInput: {
      source_system: components['schemas']['IngestSourceSystem'];
      /** @description A SOURCE_ORDER raw import of the shop; any other value is 404 RAW_IMPORT_NOT_FOUND. */
      raw_import_id: string;
      orders: components['schemas']['OrderFileIngestionRowInput'][];
    };
    OrderFileIngestionRowInput: {
      /** @description Data-record number after the header; unique within the file. */
      source_row: number;
      external_order_id: string;
      order: components['schemas']['IngestedOrderInput'];
    };
    /** @enum {string} */
    IngestSourceSystem: 'PANCAKE' | 'HARAVAN' | 'SAPO' | 'KIOTVIET';
    OrderIngestionRowInput: {
      /** @description The order's immutable id in the source system; visible ASCII only. */
      external_order_id: string;
      order: components['schemas']['IngestedOrderInput'];
    };
    OrderIngestionEnvelope: {
      data: components['schemas']['OrderIngestionResult'];
      meta: {
        correlation_id: string;
      };
    };
    OrderIngestionResult: {
      /**
       * Format: uuid
       * @description Recorded in the lineage of the orders this request created.
       */
      batch_id: string;
      source_system: components['schemas']['IngestSourceSystem'];
      created: number;
      replayed: number;
      rejected: number;
      rows: components['schemas']['OrderIngestionRow'][];
      /**
       * Format: uuid
       * @description File batches only (ingestOrderFile); the raw file every created row's lineage names.
       */
      raw_import_id?: string;
    };
    OrderIngestionRow: {
      row_no: number;
      /** @description File batches only; the row's data-record number in the file, null when it was not valid. */
      source_row?: number | null;
      /** @description Null only when the submitted value was not a valid id. */
      external_order_id: string | null;
      /** @enum {string} */
      outcome: 'CREATED' | 'REPLAYED' | 'REJECTED';
      /** Format: uuid */
      order_id: string | null;
      error: components['schemas']['OrderIngestionRowError'] | null;
    };
    OrderIngestionRowError: {
      /** @description VALIDATION_ERROR, SCOPE_FORBIDDEN, IDEMPOTENCY_CONFLICT, DUPLICATE_ORDER_CODE or (file rows) SOURCE_ROW_CONFLICT. */
      code: string;
      /** @description The HTTP status this row would have had on its own (400, 403 or 409). */
      status: number;
      message: string;
      fields: {
        field: string;
        code: string;
        message: string;
      }[];
    };
    OrderIngestionBatchSummary: {
      /** Format: uuid */
      batch_id: string;
      source_system: components['schemas']['IngestSourceSystem'];
      /** @enum {string} */
      channel: 'API' | 'FILE';
      /** Format: date-time */
      ingested_at: string;
      /**
       * Format: uuid
       * @description The user who sent the batch.
       */
      ingested_by: string;
      row_count: number;
      created: number;
      replayed: number;
      rejected: number;
    };
    OrderIngestionBatchListResponse: {
      data: components['schemas']['OrderIngestionBatchSummary'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
        /** @description True when a later page holds at least one more batch. */
        has_more: boolean;
      };
    };
    OrderIngestionBatch: components['schemas']['OrderIngestionBatchSummary'] & {
      rows: components['schemas']['OrderIngestionStoredRow'][];
    };
    OrderIngestionBatchEnvelope: {
      data: components['schemas']['OrderIngestionBatch'];
      meta: {
        correlation_id: string;
      };
    };
    OrderIngestionStoredRow: {
      row_no: number;
      external_order_id: string | null;
      /** @enum {string} */
      outcome: 'CREATED' | 'REPLAYED' | 'REJECTED';
      /** Format: uuid */
      order_id: string | null;
      error: components['schemas']['OrderIngestionStoredRowError'] | null;
    };
    /** @description A rejected row's error as stored, without server messages. */
    OrderIngestionStoredRowError: {
      code: string;
      status: number;
      fields: {
        field: string;
        code: string;
      }[];
    };
    AuditPeriodInput: {
      /** Format: uuid */
      carrier_account_id: string;
      /** Format: date */
      period_start: string;
      /**
       * Format: date
       * @description Inclusive; not before period_start and at most 365 days after it.
       */
      period_end: string;
    };
    SettlementPeriod: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** Format: date */
      period_start: string;
      /** Format: date */
      period_end: string;
      /** @enum {string} */
      status: 'OPEN' | 'CLOSED';
      /**
       * Format: date-time
       * @description Set while CLOSED; null while OPEN (a reopen clears it).
       */
      closed_at: string | null;
      /** Format: uuid */
      closed_by: string | null;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
    };
    AuditPeriodReopenInput: {
      /** @enum {string} */
      reason_code: 'LATE_CARRIER_DATA' | 'BANK_CORRECTION' | 'AUDIT_CORRECTION' | 'OTHER';
      /** @description Not blank, no control characters; at most 500 code points after NFC. */
      note: string;
    };
    SettlementPeriodResponse: {
      data: components['schemas']['SettlementPeriod'];
      meta: {
        correlation_id: string;
      };
    };
    SettlementPeriodListResponse: {
      data: components['schemas']['SettlementPeriod'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
    };
    SettlementBatchInput: {
      external_batch_ref: string;
      /** @description Integer VND; a fraction or exponent literal is 400. */
      carrier_reported_amount_vnd: number;
      /** @description FEAT-BAT-01 A2. Waybills the carrier statement says the batch covers. Optional; absent is stored as not stated (null), never as 0. */
      carrier_reported_waybill_count?: number;
    };
    SettlementBatchTransferInput: {
      /** Format: date */
      reported_on: string;
    };
    SettlementBatchBankMatchInput: {
      /** @description Integer VND the bank shows received for the batch; 0 means nothing matched. */
      received_amount_vnd: number;
    };
    SettlementBatch: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      period_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      external_batch_ref: string;
      carrier_reported_amount_vnd: number;
      /** @description Waybills the carrier stated for the batch; null when not stated. */
      carrier_reported_waybill_count: number | null;
      /** @enum {string} */
      carrier_transfer_status: 'NOT_REPORTED' | 'REPORTED';
      /** Format: date */
      carrier_reported_on: string | null;
      /** @enum {string} */
      bank_status: 'NO_DATA' | 'UNMATCHED' | 'MATCHED_FULL' | 'RECEIVED_SHORT' | 'RECEIVED_OVER';
      bank_received_amount_vnd: number | null;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
    };
    SettlementBatchResponse: {
      data: components['schemas']['SettlementBatch'];
      meta: {
        correlation_id: string;
      };
    };
    SettlementBatchListResponse: {
      data: components['schemas']['SettlementBatch'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
      totals: components['schemas']['SettlementBatchPeriodTotals'];
    };
    /** @description FEAT-BAT-01 A2. Control totals over every batch of the period, whatever the page. A missing waybill count or bank observation is counted separately, never added as 0. */
    SettlementBatchPeriodTotals: {
      batch_count: number;
      /** @description Sum of the batches' carrier-reported amounts, integer VND. */
      carrier_reported_amount_vnd: number;
      /** @description Sum of the stated waybill counts. */
      carrier_reported_waybill_count: number;
      batches_without_waybill_count: number;
      /** @description Sum of the bank totals recorded for the batches, integer VND. */
      bank_received_amount_vnd: number;
      /** @description Batches whose bank status is NO_DATA. */
      batches_without_bank_data: number;
    };
    SettlementBatchWaybill: {
      /** Format: uuid */
      id: string;
      /** @description Row of the carrier statement import the line was promoted from. */
      row_number: number;
      waybill: string;
      cod_vnd: number;
      fee_total_vnd: number;
      /** @description cod_vnd minus fee_total_vnd; negative when the fee exceeds the COD. */
      net_vnd: number;
    };
    SettlementBatchWaybillTotals: {
      line_count: number;
      cod_vnd: number;
      fee_total_vnd: number;
      net_vnd: number;
      /** @description The batch control amount. */
      carrier_reported_amount_vnd: number;
      /** @description net_vnd minus carrier_reported_amount_vnd; 0 exactly when MATCHED. */
      difference_vnd: number;
      /**
       * @description MATCHED when net_vnd equals carrier_reported_amount_vnd, MISMATCH when it differs, NO_LINES when the batch has no member line (difference_vnd is then minus the amount).
       * @enum {string}
       */
      control_status: 'MATCHED' | 'MISMATCH' | 'NO_LINES';
      /** @description The waybill count the carrier stated for the batch; null when not stated. */
      carrier_reported_waybill_count: number | null;
      /**
       * @description NOT_STATED when no count was stated, MATCHED when it equals line_count, else MISMATCH.
       * @enum {string}
       */
      waybill_count_status: 'MATCHED' | 'MISMATCH' | 'NOT_STATED';
    };
    SettlementBatchWaybillListResponse: {
      data: components['schemas']['SettlementBatchWaybill'][];
      totals: components['schemas']['SettlementBatchWaybillTotals'];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
    };
    BankMatchSuggestionCandidate: {
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      /**
       * Format: uuid
       * @description The latest STAGED carrier statement revision that carries the batch.
       */
      carrier_statement_import_id: string;
      batch_ref: string;
      /**
       * Format: date
       * @description The latest reported_on of the batch's lines.
       */
      batch_date: string;
      days_after_batch: number;
      /**
       * @description UNKNOWN when the transaction has no masked payer name.
       * @enum {string}
       */
      counterparty: 'MATCH' | 'NO_MATCH' | 'UNKNOWN';
      /**
       * @description HIGH when the payer name matches the carrier as well as amount and date.
       * @enum {string}
       */
      confidence: 'HIGH' | 'MEDIUM';
    };
    BankMatchSuggestionLine: {
      row_number: number;
      transaction_id: string;
      /** Format: date-time */
      posted_at: string;
      amount_vnd: number;
      counterparty_name_masked: string | null;
      /** @description Best first (confidence, then fewest days after the batch). */
      candidates: components['schemas']['BankMatchSuggestionCandidate'][];
      candidates_truncated: boolean;
    };
    BankMatchSuggestionList: {
      /** Format: uuid */
      import_id: string;
      /**
       * @description A suggestion is never a link; a person must confirm it.
       * @constant
       */
      requires_confirmation: true;
      /** @description Inbound, non-error, non-duplicate lines of the import. */
      eligible_line_count: number;
      suggested_line_count: number;
      /** @description The first 100 lines with at least one candidate, in row order. */
      lines: components['schemas']['BankMatchSuggestionLine'][];
      lines_truncated: boolean;
    };
    BankMatchSuggestionListResponse: {
      data: components['schemas']['BankMatchSuggestionList'];
      meta: components['schemas']['Meta'];
    };
    /** @description reason_code is required for REJECT and must be absent for CONFIRM. */
    BankMatchSuggestionDecisionRequest: {
      transaction_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      batch_ref: string;
      /** @enum {string} */
      decision: 'CONFIRM' | 'REJECT';
      /** @enum {string} */
      reason_code?: 'WRONG_BATCH' | 'WRONG_PAYER' | 'NOT_A_SETTLEMENT' | 'OTHER';
    };
    BankMatchSuggestionDecision: {
      /** @enum {string} */
      decision: 'CONFIRM' | 'REJECT';
      /** @description True when the same decision was already stored and nothing was written. */
      replayed: boolean;
      /** Format: uuid */
      bank_line_id: string;
      transaction_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** Format: uuid */
      carrier_statement_import_id: string;
      batch_ref: string;
      /**
       * Format: uuid
       * @description The SUGGESTED link for CONFIRM, null for REJECT.
       */
      match_id: string | null;
      /**
       * Format: uuid
       * @description The stored rejection for REJECT, null for CONFIRM.
       */
      rejection_id: string | null;
      /** @enum {string|null} */
      reason_code: 'WRONG_BATCH' | 'WRONG_PAYER' | 'NOT_A_SETTLEMENT' | 'OTHER' | null;
      /** Format: uuid */
      decided_by: string;
      /** Format: date-time */
      decided_at: string;
    };
    BankMatchSuggestionDecisionResponse: {
      data: components['schemas']['BankMatchSuggestionDecision'];
      meta: components['schemas']['Meta'];
    };
    BankStatementImportInput: {
      /** @description Ends with .csv; no path separators or control characters. */
      file_name: string;
      /** @description The exact file bytes as canonical base64. UTF-8 CSV with the header row transaction_id, posted_at, amount_vnd, direction and optional transfer_reference, counterparty_name, description. posted_at is RFC 3339 with an offset; amount_vnd is whole VND (1 to 12 digits); direction is CREDIT or DEBIT. */
      content_base64: string;
    };
    BankStatementIssue: {
      row_number: number;
      field: string;
      code: string;
      /** @enum {string} */
      severity: 'BLOCKING' | 'WARNING';
    };
    BankStatementImport: {
      /** Format: uuid */
      id: string;
      revision: number;
      /** @enum {string} */
      status: 'STAGED' | 'BLOCKED';
      file_name: string;
      file_size_bytes: number;
      file_sha256: string;
      mapping_version: number;
      normalization_version: number;
      line_count: number;
      error_line_count: number;
      warning_line_count: number;
      /** @description Lines repeating a transaction already in the file or staged earlier. */
      duplicate_line_count: number;
      /** @description Inbound (CREDIT) lines without a blocking issue that are not duplicates. */
      candidate_line_count: number;
      /** @description Issues of the first 100 lines that have any, in row order. */
      issues: components['schemas']['BankStatementIssue'][];
      issues_truncated: boolean;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
    };
    BankStatementImportResponse: {
      data: components['schemas']['BankStatementImport'];
      meta: components['schemas']['Meta'];
    };
    /** @description A stored bank statement import without its issues (FEAT-IMP-05 A2). */
    BankStatementImportSummary: {
      /** Format: uuid */
      id: string;
      revision: number;
      /** @enum {string} */
      status: 'STAGED' | 'BLOCKED';
      file_name: string;
      file_size_bytes: number;
      file_sha256: string;
      mapping_version: number;
      normalization_version: number;
      line_count: number;
      error_line_count: number;
      warning_line_count: number;
      duplicate_line_count: number;
      candidate_line_count: number;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
    };
    BankStatementImportListResponse: {
      data: {
        items: components['schemas']['BankStatementImportSummary'][];
        /** @description Null on the final or empty page. */
        next_cursor: string | null;
      };
      meta: components['schemas']['Meta'];
    };
    BankStatementLineIssue: {
      field: string;
      code: string;
      /** @enum {string} */
      severity: 'BLOCKING' | 'WARNING';
    };
    BankStatementLine: {
      row_number: number;
      /** @enum {string} */
      status: 'VALID' | 'WARNING' | 'ERROR';
      transaction_id: string | null;
      /**
       * Format: date-time
       * @description The stored UTC instant to the millisecond; finer digits stay in raw_payload.
       */
      posted_at: string | null;
      amount_vnd: number | null;
      /** @enum {string|null} */
      direction: 'CREDIT' | 'DEBIT' | null;
      /** @description Kept exactly as written, surrounding spaces included. */
      transfer_reference: string | null;
      /** @description Only on CREDIT lines; the first character of each word plus ***. */
      counterparty_name_masked: string | null;
      is_duplicate: boolean;
      raw_sha256: string;
      canonical_sha256: string | null;
      /** @description The line's template cells after redaction: the inbound name masked, the outbound name empty, no description. */
      raw_payload: {
        [key: string]: string;
      };
      /** @description Every stored issue of the line; empty on a VALID line. */
      issues: components['schemas']['BankStatementLineIssue'][];
    };
    BankStatementLineListResponse: {
      data: {
        /** Format: uuid */
        import_id: string;
        items: components['schemas']['BankStatementLine'][];
        /** @description Null on the final or empty page. */
        next_cursor: string | null;
      };
      meta: components['schemas']['Meta'];
    };
    BankStatementPromotion: {
      /** Format: uuid */
      import_id: string;
      revision: number;
      /**
       * Format: uuid
       * @description The FEAT-IMP-01 raw bank statement file of the same SHA-256, when held.
       */
      raw_source_file_id: string | null;
      /** @description Bank transactions promoted, inbound plus outbound. */
      transaction_count: number;
      credit_transaction_count: number;
      debit_transaction_count: number;
      /** @description Duplicate lines left out; their transaction is the earlier line's. */
      duplicate_line_count: number;
      /** Format: uuid */
      promoted_by: string;
      /** Format: date-time */
      promoted_at: string;
    };
    BankStatementPromotionResponse: {
      data: components['schemas']['BankStatementPromotion'];
      meta: components['schemas']['Meta'];
    };
    BankExactMatchBatch: {
      /** Format: uuid */
      carrier_account_id: string;
      /**
       * Format: uuid
       * @description Latest STAGED carrier statement import of the account that carries the batch.
       */
      carrier_statement_import_id: string;
      batch_ref: string;
    };
    BankExactMatchOutcome: {
      row_number: number;
      transaction_id: string;
      /** @enum {string} */
      outcome: 'MATCHED' | 'ALREADY_MATCHED' | 'UNLINKED' | 'AMBIGUOUS' | 'NO_MATCH';
      /** @description The new link for MATCHED; null for every other outcome. */
      batch: components['schemas']['BankExactMatchBatch'] | null;
    };
    BankExactMatchRun: {
      /** Format: uuid */
      import_id: string;
      /** @enum {string} */
      match_kind: 'EXACT_REFERENCE';
      eligible_count: number;
      matched_count: number;
      already_matched_count: number;
      /** @description Transactions a Finance approver unlinked; never linked again (FEAT-BNK-01 A2). */
      unlinked_count: number;
      ambiguous_count: number;
      no_match_count: number;
      /** @description The first 100 eligible lines in row order. */
      outcomes: components['schemas']['BankExactMatchOutcome'][];
      outcomes_truncated: boolean;
    };
    BankExactMatchRunResponse: {
      data: components['schemas']['BankExactMatchRun'];
      meta: components['schemas']['Meta'];
    };
    FindingCasePeriods: {
      /** Format: uuid */
      case_id: string;
      /** Format: uuid */
      finding_id: string;
      /** @description The Vietnam calendar month the case was opened in. */
      origin_period: string;
      /** @description Every period the case was carried into, oldest first. */
      periods: {
        period: string;
        /** Format: uuid */
        carried_by: string;
        /** Format: date-time */
        carried_at: string;
      }[];
    };
    FindingCasePeriodsResponse: {
      data: components['schemas']['FindingCasePeriods'];
      meta: {
        correlation_id: string;
      };
    };
    BankLineAllocationInput: {
      /**
       * Format: uuid
       * @description A line of a FEAT-IMP-05 bank statement import of the session shop.
       */
      bank_line_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** @description The carrier statement's batch reference, compared exactly. */
      batch_ref: string;
      /** @description Whole VND written as a plain integer literal (no fraction or exponent). */
      amount_vnd: number;
    };
    BankAllocation: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      bank_line_id: string;
      transaction_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      batch_ref: string;
      /**
       * Format: uuid
       * @description The carrier statement revision whose batch net was checked.
       */
      carrier_statement_import_id: string;
      amount_vnd: number;
      /** Format: uuid */
      allocated_by: string;
      /** Format: date-time */
      created_at: string;
      line_amount_vnd: number;
      /** @description Allocated from the bank line to every batch, this link included. */
      line_allocated_vnd: number;
      line_remaining_vnd: number;
      /** @description COD minus fees of the batch in its latest STAGED revision; may be zero or less. */
      batch_net_vnd: number;
      /** @description Allocated to the batch from every bank line, this link included. */
      batch_allocated_vnd: number;
      /** @description Negative only when a later carrier revision lowered the batch net. */
      batch_remaining_vnd: number;
    };
    BankAllocationResponse: {
      data: components['schemas']['BankAllocation'];
      meta: components['schemas']['Meta'];
    };
    BankAllocationLink: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      bank_line_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      batch_ref: string;
      /** Format: uuid */
      carrier_statement_import_id: string;
      amount_vnd: number;
      /** Format: uuid */
      allocated_by: string;
      /** Format: date-time */
      created_at: string;
    };
    BankAllocationLineTotals: {
      /** Format: uuid */
      bank_line_id: string;
      transaction_id: string | null;
      amount_vnd: number;
      /** @description Every live link of the line, including links to accounts outside the caller's grants. */
      allocated_vnd: number;
      remaining_vnd: number;
    };
    BankAllocationBatchTotals: {
      /** Format: uuid */
      carrier_account_id: string;
      batch_ref: string;
      /**
       * Format: uuid
       * @description The latest STAGED carrier statement revision that carries the batch.
       */
      carrier_statement_import_id: string;
      /** @description COD minus fees of that revision; may be zero or less. */
      net_vnd: number;
      allocated_vnd: number;
      /** @description Negative only when the batch is over-allocated. */
      remaining_vnd: number;
      /** @description True when a later carrier revision lowered the net below what is allocated. */
      over_allocated: boolean;
    };
    BankAllocationList: {
      items: components['schemas']['BankAllocationLink'][];
      has_more: boolean;
      line: components['schemas']['BankAllocationLineTotals'] | null;
      batch: components['schemas']['BankAllocationBatchTotals'] | null;
    };
    BankAllocationListResponse: {
      data: components['schemas']['BankAllocationList'];
      meta: components['schemas']['Meta'];
    };
    BankAllocationReversalInput: {
      /** @enum {string} */
      reason_code: 'WRONG_BATCH' | 'WRONG_AMOUNT' | 'WRONG_LINE' | 'DUPLICATE' | 'OTHER';
      /** @description NFC, not blank, no control characters. Kept in the reversal record, not the audit log. */
      note: string;
    };
    BankAllocationReversal: {
      /** Format: uuid */
      allocation_id: string;
      /** Format: uuid */
      bank_line_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      batch_ref: string;
      /** Format: uuid */
      carrier_statement_import_id: string;
      amount_vnd: number;
      /** Format: uuid */
      allocated_by: string;
      /** Format: date-time */
      allocated_at: string;
      /** Format: uuid */
      reversed_by: string;
      /** Format: date-time */
      reversed_at: string;
      /** @enum {string} */
      reason_code: 'WRONG_BATCH' | 'WRONG_AMOUNT' | 'WRONG_LINE' | 'DUPLICATE' | 'OTHER';
      note: string;
    };
    BankAllocationReversalResponse: {
      data: components['schemas']['BankAllocationReversal'];
      meta: components['schemas']['Meta'];
    };
    BankReferenceMatchLink: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      bank_line_id: string;
      /** Format: uuid */
      import_id: string;
      row_number: number;
      transaction_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** Format: uuid */
      carrier_statement_import_id: string;
      batch_ref: string;
      /** @enum {string} */
      match_kind: 'EXACT_REFERENCE' | 'SUGGESTED';
      /** Format: uuid */
      matched_by: string;
      /** Format: date-time */
      created_at: string;
    };
    BankReferenceMatchList: {
      items: components['schemas']['BankReferenceMatchLink'][];
      has_more: boolean;
    };
    BankReferenceMatchListResponse: {
      data: components['schemas']['BankReferenceMatchList'];
      meta: components['schemas']['Meta'];
    };
    BankReferenceUnlinkRequest: {
      /** @enum {string} */
      reason_code: 'WRONG_BATCH' | 'WRONG_REFERENCE' | 'DUPLICATE' | 'OTHER';
      /** @description NFC, not blank, no control characters. Kept in the unlink record, not the audit log. */
      note: string;
    };
    BankReferenceUnlink: {
      /** Format: uuid */
      match_id: string;
      /** Format: uuid */
      bank_line_id: string;
      transaction_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** Format: uuid */
      carrier_statement_import_id: string;
      batch_ref: string;
      /** @enum {string} */
      match_kind: 'EXACT_REFERENCE' | 'SUGGESTED';
      /** Format: uuid */
      matched_by: string;
      /** Format: date-time */
      matched_at: string;
      /** Format: uuid */
      unlinked_by: string;
      /** Format: date-time */
      unlinked_at: string;
      /** @enum {string} */
      reason_code: 'WRONG_BATCH' | 'WRONG_REFERENCE' | 'DUPLICATE' | 'OTHER';
      note: string;
    };
    BankReferenceUnlinkResponse: {
      data: components['schemas']['BankReferenceUnlink'];
      meta: components['schemas']['Meta'];
    };
    BankAllocationInput: {
      /** Format: uuid */
      bank_transaction_id: string;
      allocated_amount_vnd: number;
      confirmation_note?: string;
    };
    CaseTransitionInput: {
      target_status: string;
      reason: string;
      evidence_ids?: string[];
      amount_vnd?: number;
    };
    BulkActionRequest: {
      /** @enum {string} */
      entity_type: 'users' | 'branches' | 'warehouses';
      /** @enum {string} */
      action: 'activate' | 'deactivate' | 'assign_scopes' | 'export_csv';
      /** @description User, branch or warehouse IDs; at most BULK_ACTION_MAX_ITEMS. Duplicates are merged. */
      ids: string[];
      /** @description Must be true for deactivate (CONFIRMATION_REQUIRED otherwise). */
      confirm?: boolean;
      params?: {
        /** @description Required and nonblank to deactivate users (VALIDATION_ERROR, field params.reason, code REQUIRED, otherwise). Stored in the audit only as [REDACTED]. */
        reason?: string;
        /** @description assign_scopes only. Replaces the user's store scopes. Elements are '*' or letters, digits, '_' and '-', at most 64 characters; duplicates are merged. assign_scopes needs store_scopes, warehouse_scopes or both. */
        store_scopes?: string[];
        /** @description assign_scopes only. Replaces the user's warehouse scopes; same rules as store_scopes. */
        warehouse_scopes?: string[];
      };
      idempotency_key?: string;
    };
    BulkActionItemResult: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      status: 'SUCCEEDED' | 'FAILED';
      data?: {
        [key: string]: unknown;
      };
      error?: {
        code: string;
        message: string;
      };
    };
    BulkActionResponse: {
      data: {
        /** Format: uuid */
        batch_id: string;
        entity_type: string;
        action: string;
        total_count: number;
        success_count: number;
        failure_count: number;
        is_partial_failure: boolean;
        results: components['schemas']['BulkActionItemResult'][];
        succeeded_ids: string[];
        failed_ids: string[];
        /** @description export_csv only. Users header id,full_name_masked,email_masked,phone_masked,role,status, store_scopes,warehouse_scopes,created_at; scope lists joined with ';', keeping UUID and * grants and redacting other names. Branches header id,name,code,phone_masked,status,is_default,created_at. Warehouses header id,name,code,contact_name_masked,contact_phone_masked,district,city,status,is_default,created_at (contact name one initial per word, no street address). */
        csv?: string;
      };
      meta: components['schemas']['Meta'];
    };
    CommandResponse: {
      data: {
        /** Format: uuid */
        command_id: string;
        /** @enum {string} */
        status: 'PENDING' | 'SUCCEEDED' | 'FAILED' | 'OUTCOME_UNKNOWN';
        /** Format: uuid */
        resource_id?: string;
        next_action?: string;
      };
      meta: components['schemas']['Meta'];
    };
    ClaimTrackingInput:
      | components['schemas']['ClaimTrackingReferenceInput']
      | components['schemas']['ClaimTrackingOutcomeInput']
      | components['schemas']['ClaimTrackingPartialInput']
      | components['schemas']['ClaimTrackingSupplementInput'];
    ClaimTrackingReferenceInput: {
      /** @constant */
      kind: 'CARRIER_REFERENCE';
      carrier_reference: string;
    };
    ClaimTrackingOutcomeInput: {
      /** @constant */
      kind: 'CARRIER_RESPONSE';
      /** @enum {string} */
      outcome: 'ACCEPTED_FULL' | 'REJECTED';
    };
    ClaimTrackingPartialInput: {
      /** @constant */
      kind: 'CARRIER_RESPONSE';
      /** @constant */
      outcome: 'ACCEPTED_PARTIAL';
      accepted_amount: number;
    };
    ClaimTrackingSupplementInput: {
      /** @constant */
      kind: 'SUPPLEMENT';
    };
    ClaimTrackingEvent: {
      /** Format: uuid */
      event_id: string;
      /** Format: uuid */
      claim_id: string;
      /** @enum {string} */
      kind: 'CARRIER_REFERENCE' | 'CARRIER_RESPONSE' | 'SUPPLEMENT';
      carrier_reference: string | null;
      /** @enum {string|null} */
      outcome: 'ACCEPTED_FULL' | 'ACCEPTED_PARTIAL' | 'REJECTED' | null;
      accepted_amount: number | null;
      /** @enum {string} */
      claim_status: 'SUBMITTED' | 'IN_REVIEW' | 'ACCEPTED' | 'REJECTED';
      /** Format: uuid */
      recorded_by: string;
      /** Format: date-time */
      recorded_at: string;
    };
    ClaimTrackingEventResponse: {
      data: components['schemas']['ClaimTrackingEvent'];
      meta: {
        correlation_id: string;
        replayed: boolean;
      };
    };
    /** @enum {string} */
    RetentionDataClass: 'SOURCE_ORDER_PII' | 'IMPORT_RAW_FILES' | 'EXPORT_FILES' | 'EVIDENCE_MEDIA';
    RetentionPolicyInput: {
      data_class: components['schemas']['RetentionDataClass'];
      /** @description Whole days written as an integer literal; null turns automatic deletion off. */
      retention_days: number | null;
    };
    RetentionPolicy: {
      data_class: components['schemas']['RetentionDataClass'];
      retention_days: number | null;
      /** Format: uuid */
      updated_by: string | null;
      /** Format: date-time */
      updated_at: string | null;
    };
    RetentionPolicyResponse: {
      data: components['schemas']['RetentionPolicy'];
      meta: components['schemas']['Meta'];
    };
    RetentionPolicyListResponse: {
      data: components['schemas']['RetentionPolicy'][];
      meta: components['schemas']['Meta'];
    };
    ClaimAcceptedUnpaid: {
      /** Format: date-time */
      accepted_at: string | null;
      days: number | null;
      aging_tier: number | null;
    };
    ClaimTracking: {
      /** Format: uuid */
      claim_id: string;
      /** @enum {string} */
      claim_status: 'DRAFT' | 'SUBMITTED' | 'IN_REVIEW' | 'ACCEPTED' | 'REJECTED' | 'CLOSED';
      carrier_reference: string | null;
      requested_amount: number;
      accepted_amount: number;
      recovered_amount: number;
      /** Format: date-time */
      as_of: string;
      /** Format: date-time */
      submitted_at: string | null;
      days_since_submission: number | null;
      /** Format: date-time */
      last_response_at: string | null;
      days_since_last_response: number | null;
      accepted_unpaid: components['schemas']['ClaimAcceptedUnpaid'] | null;
      events: components['schemas']['ClaimTrackingEvent'][];
      events_truncated: boolean;
    };
    ClaimTrackingResponse: {
      data: components['schemas']['ClaimTracking'];
      meta: {
        correlation_id: string;
      };
    };
    /** @enum {string} */
    ClaimPolicyCarrier: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
    /** @enum {string} */
    ClaimPolicyCategory: 'LOST' | 'DAMAGED' | 'FEE' | 'COD';
    /** @enum {string} */
    ClaimPolicyTrigger: 'PICKED_UP' | 'DELIVERED' | 'RETURN_RECEIVED' | 'STATEMENT_RECEIVED';
    /** @enum {string} */
    ClaimPolicyEvidence:
      | 'PACKING_PHOTO'
      | 'PACKING_VIDEO'
      | 'INVOICE'
      | 'DELIVERY_PROOF'
      | 'RETURN_RECEIPT_PHOTO'
      | 'CARRIER_STATEMENT'
      | 'CORRESPONDENCE';
    /** @enum {string} */
    ClaimPolicyStatus: 'DRAFT' | 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';
    ClaimPolicyEmptyActionInput: Record<string, never>;
    ClaimPolicyRejectInput: {
      /** @description Reviewer explanation for rejecting the pending claim policy version. The server normalizes the value to NFC first, then requires 1 to 500 Unicode code points after NFC, no control characters and not only whitespace (VALIDATION_ERROR, field reason, otherwise); the stored review_note is that NFC value, untrimmed. maxLength 2000 is only the wire bound (4 times 500) so decomposed input, such as conjoining Hangul jamo or a base letter plus combining marks, that is 500 code points or fewer after NFC is not refused by schema validation. */
      reason: string;
    };
    ClaimPolicyInput: {
      carrier_code: components['schemas']['ClaimPolicyCarrier'];
      claim_category: components['schemas']['ClaimPolicyCategory'];
      trigger_event: components['schemas']['ClaimPolicyTrigger'];
      deadline_days: number;
      evidence_requirements: components['schemas']['ClaimPolicyEvidence'][];
      /** @description Contract or carrier document and clause the deadline comes from (BR-CLM-01). */
      source_reference: string;
      /** Format: date */
      effective_from: string;
      /** Format: date */
      effective_to?: string | null;
    };
    CarrierStatementImportInput: {
      /** Format: uuid */
      carrier_account_id: string;
      /** @description At least one character before .csv (after trimming); no path separators, control characters or lone surrogates. */
      file_name: string;
      /** @description UTF-8 CSV text with the header row waybill, source_order_id (optional), batch_ref, reported_on, cod_vnd, fee_base_vnd, fee_surcharge_vnd, fee_cod_vnd, fee_insurance_vnd, fee_return_vnd, fee_vat_vnd, charged_weight_g, batch_total_cod_vnd, batch_total_fee_vnd. Amounts are whole VND without separators: line amounts at most 10 digits, declared batch totals any non-negative safe integer. */
      content: string;
    };
    CarrierStatementBatch: {
      batch_ref: string;
      line_count: number;
      /** @description Sum of the readable line COD amounts, integer VND. */
      cod_total_vnd: number;
      /** @description Sum of the readable line fee totals (all components), integer VND. */
      fee_total_vnd: number;
      declared_cod_total_vnd: number | null;
      declared_fee_total_vnd: number | null;
      /** @enum {string} */
      control_status: 'MATCHED' | 'MISMATCH' | 'UNVERIFIABLE';
    };
    CarrierStatementIssue: {
      row_number: number;
      field: string;
      code: string;
      /** @enum {string} */
      severity: 'BLOCKING' | 'WARNING';
    };
    CarrierStatementImport: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      carrier_account_id: string;
      revision: number;
      /** @enum {string} */
      status: 'STAGED' | 'BLOCKED';
      file_name: string;
      file_size_bytes: number;
      file_sha256: string;
      mapping_version: number;
      normalization_version: number;
      line_count: number;
      error_line_count: number;
      warning_line_count: number;
      batches: components['schemas']['CarrierStatementBatch'][];
      /** @description Issues of the first 100 lines that have any, in row order. */
      issues: components['schemas']['CarrierStatementIssue'][];
      issues_truncated: boolean;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
    };
    CarrierStatementImportResponse: {
      data: components['schemas']['CarrierStatementImport'];
      meta: components['schemas']['Meta'];
    };
    CarrierStatementLineLinkInput: {
      /** Format: uuid */
      shipment_id: string;
      /** @description Why the line is linked or unlinked; 3 to 500 characters after trimming (NFC), no control characters other than tab and line breaks. */
      reason: string;
    };
    CarrierStatementLineUnlinkInput: {
      /** @description Why the line is linked or unlinked; 3 to 500 characters after trimming (NFC), no control characters other than tab and line breaks. */
      reason: string;
    };
    CarrierStatementLineMatch: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      line_id: string;
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** Format: uuid */
      shipment_id: string;
      /** @enum {string} */
      status: 'LINKED' | 'UNLINKED';
      link_reason: string;
      /** Format: uuid */
      linked_by: string;
      /** Format: date-time */
      linked_at: string;
      unlink_reason: string | null;
      /** Format: uuid */
      unlinked_by: string | null;
      /** Format: date-time */
      unlinked_at: string | null;
    };
    CarrierStatementLineMatchResponse: {
      data: components['schemas']['CarrierStatementLineMatch'];
      meta: components['schemas']['Meta'];
    };
    ManualMatchQueueItem: {
      /** Format: uuid */
      line_id: string;
      row_number: number;
      /** @enum {string} */
      status: 'VALID' | 'WARNING';
      waybill: string | null;
      source_order_id: string | null;
      batch_ref: string | null;
      /** Format: date */
      reported_on: string | null;
      /** @description The stored automatic waybill result, or null when matching has not run. */
      auto_match: null | {
        /** @enum {string} */
        status: 'MATCHED' | 'NO_MATCH' | 'AMBIGUOUS';
        /** @enum {string|null} */
        reason: 'NO_CANDIDATE' | 'NO_SOURCE_ORDER_ID' | 'AMBIGUOUS_CANDIDATES' | null;
      };
      /** @description The active manual link of the line, or null. */
      active_match: null | {
        /** Format: uuid */
        id: string;
        /**
         * Format: uuid
         * @description Null when the shipment is outside the caller's order read scope.
         */
        shipment_id: string | null;
        shipment_in_scope: boolean;
        link_reason: string;
        /** Format: uuid */
        linked_by: string;
        /** Format: date-time */
        linked_at: string;
      };
    };
    ManualMatchQueuePage: {
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      state: 'OPEN' | 'LINKED';
      items: components['schemas']['ManualMatchQueueItem'][];
      next_cursor: string | null;
    };
    ManualMatchQueueResponse: {
      data: components['schemas']['ManualMatchQueuePage'];
      meta: components['schemas']['Meta'];
    };
    LateDeliveryFinding: {
      row_number: number;
      waybill: string;
      /** Format: uuid */
      shipment_id: string;
      /** @enum {string} */
      outcome: 'LATE_SUSPECTED';
      /** @enum {string} */
      evidence_level: 'SUSPECTED';
      /**
       * Format: date-time
       * @description The first IN_TRANSIT tracking event.
       */
      picked_up_at: string;
      /**
       * Format: date-time
       * @description The first DELIVERED tracking event.
       */
      delivered_at: string;
      /** @description Whole minutes from picked_up_at to delivered_at. */
      transit_minutes: number;
      /** @description Transit minutes beyond the reference; a suspicion only, no money. */
      over_minutes: number;
      /** @description OUT_FOR_DELIVERY tracking events; a possible cause, not verified. */
      delivery_attempts: number;
    };
    LateDeliveryCheckCounts: {
      ON_TIME: number;
      LATE_SUSPECTED: number;
      NOT_DELIVERED: number;
      NO_SHIPMENT: number;
      UNVERIFIABLE: number;
    };
    LateDeliveryCheck: {
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      reference_hours: number;
      /** @enum {string} */
      evidence_level: 'SUSPECTED';
      /** @description Evidence that would be needed before any result could be verified. */
      unverified_evidence: ('DELIVERY_POLICY' | 'DELAY_CAUSE')[];
      line_count: number;
      counts: components['schemas']['LateDeliveryCheckCounts'];
      /** @description The first 100 LATE_SUSPECTED results, in row order. */
      findings: components['schemas']['LateDeliveryFinding'][];
      findings_truncated: boolean;
      /** Format: uuid */
      checked_by: string;
      /** Format: date-time */
      checked_at: string;
    };
    LateDeliveryCheckResponse: {
      data: components['schemas']['LateDeliveryCheck'];
      meta: components['schemas']['Meta'];
    };
    CarrierStatementImportSummary: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      carrier_account_id: string;
      revision: number;
      /** @enum {string} */
      status: 'STAGED' | 'BLOCKED';
      file_name: string;
      file_size_bytes: number;
      file_sha256: string;
      mapping_version: number;
      normalization_version: number;
      line_count: number;
      error_line_count: number;
      warning_line_count: number;
      batches: components['schemas']['CarrierStatementBatch'][];
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
    };
    CarrierStatementImportListResponse: {
      data: {
        items: components['schemas']['CarrierStatementImportSummary'][];
        /** @description Null on the final or empty page. */
        next_cursor: string | null;
      };
      meta: components['schemas']['Meta'];
    };
    CarrierStatementLineIssue: {
      field: string;
      code: string;
      /** @enum {string} */
      severity: 'BLOCKING' | 'WARNING';
    };
    CarrierStatementLine: {
      row_number: number;
      /** @enum {string} */
      status: 'VALID' | 'WARNING' | 'ERROR';
      waybill: string | null;
      source_order_id: string | null;
      batch_ref: string | null;
      /** Format: date */
      reported_on: string | null;
      cod_vnd: number | null;
      fee_base_vnd: number | null;
      fee_surcharge_vnd: number | null;
      fee_cod_vnd: number | null;
      fee_insurance_vnd: number | null;
      fee_return_vnd: number | null;
      fee_vat_vnd: number | null;
      fee_total_vnd: number | null;
      charged_weight_g: number | null;
      raw_sha256: string;
      /** @description The line's cells as read from the file, by header name. */
      raw_payload: {
        [key: string]: string;
      };
      /** @description Every stored issue of the line; empty on a VALID line. */
      issues: components['schemas']['CarrierStatementLineIssue'][];
    };
    CarrierStatementLineListResponse: {
      data: {
        /** Format: uuid */
        import_id: string;
        items: components['schemas']['CarrierStatementLine'][];
        /** @description Null on the final or empty page. */
        next_cursor: string | null;
      };
      meta: components['schemas']['Meta'];
    };
    CodFinding: {
      row_number: number;
      waybill: string;
      /** Format: uuid */
      shipment_id: string;
      /** @enum {string} */
      shipment_status: 'DELIVERED' | 'RETURNED' | 'CANCELLED';
      /** @enum {string} */
      outcome: 'COD_SHORT' | 'COD_OVER';
      carrier_cod_vnd: number;
      expected_cod_vnd: number;
      /** @description Carrier COD minus expected COD, integer VND; negative when short. */
      difference_vnd: number;
      /** @description The absolute difference, a suspected amount only (not verified or accepted). */
      suspected_amount_vnd: number;
    };
    CodCheckCounts: {
      MATCHED: number;
      COD_SHORT: number;
      COD_OVER: number;
      NO_SHIPMENT: number;
      UNVERIFIABLE: number;
    };
    CodCheck: {
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      line_count: number;
      counts: components['schemas']['CodCheckCounts'];
      /** @description The first 100 COD_SHORT and COD_OVER results, in row order. */
      findings: components['schemas']['CodFinding'][];
      findings_truncated: boolean;
      /** Format: uuid */
      checked_by: string;
      /** Format: date-time */
      checked_at: string;
    };
    CodCheckResponse: {
      data: components['schemas']['CodCheck'];
      meta: components['schemas']['Meta'];
    };
    CodResultItem: {
      row_number: number;
      waybill: string;
      /**
       * Format: uuid
       * @description Null for NO_SHIPMENT.
       */
      shipment_id: string | null;
      /** @description The shipment status when the check ran; null for NO_SHIPMENT. */
      shipment_status: string | null;
      /** @enum {string} */
      outcome: 'MATCHED' | 'COD_SHORT' | 'COD_OVER' | 'NO_SHIPMENT' | 'UNVERIFIABLE';
      carrier_cod_vnd: number;
      /** @description Null unless the outcome is MATCHED, COD_SHORT or COD_OVER. */
      expected_cod_vnd: number | null;
      /** @description Carrier COD minus expected COD, integer VND; null when not compared. */
      difference_vnd: number | null;
      /** @description The absolute difference, a suspected amount only; null when not compared. */
      suspected_amount_vnd: number | null;
    };
    CodResultPage: {
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      /**
       * @description The outcome filter of this listing; null when unfiltered.
       * @enum {string|null}
       */
      outcome: 'MATCHED' | 'COD_SHORT' | 'COD_OVER' | 'NO_SHIPMENT' | 'UNVERIFIABLE' | null;
      items: components['schemas']['CodResultItem'][];
      next_cursor: string | null;
    };
    CodResultPageResponse: {
      data: components['schemas']['CodResultPage'];
      meta: components['schemas']['Meta'];
    };
    CarrierStatementDeductionEntry: {
      /** Format: uuid */
      line_id: string;
      row_number: number;
      batch_ref: string | null;
      /** Format: date */
      reported_on: string | null;
      amount_vnd: number;
      raw_sha256: string;
      /** @enum {string} */
      occurrence: 'FIRST' | 'REPEAT';
    };
    CarrierStatementDeductionFinding: {
      waybill: string;
      /** @enum {string} */
      fee_component: 'BASE' | 'SURCHARGE' | 'COD' | 'INSURANCE' | 'RETURN' | 'VAT';
      /** @enum {string} */
      kind: 'IDENTICAL_LINE' | 'SAME_AMOUNT' | 'DIFFERENT_AMOUNT';
      occurrence_count: number;
      charged_total_vnd: number;
      suspected_repeat_vnd: number;
      /** @description The first 20 lines of the repetition in row order; the first is FIRST. */
      entries: components['schemas']['CarrierStatementDeductionEntry'][];
      entries_truncated: boolean;
    };
    CarrierStatementDuplicateDeductions: {
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      revision: number;
      /** @enum {string} */
      import_status: 'STAGED' | 'BLOCKED';
      rule_version: number;
      line_count: number;
      scanned_line_count: number;
      excluded_line_count: number;
      finding_count: number;
      suspected_repeat_total_vnd: number;
      /** @description The first 200 findings, ordered by their first row, then fee component. */
      findings: components['schemas']['CarrierStatementDeductionFinding'][];
      findings_truncated: boolean;
    };
    CarrierStatementDuplicateDeductionsResponse: {
      data: components['schemas']['CarrierStatementDuplicateDeductions'];
      meta: components['schemas']['Meta'];
    };
    CarrierStatementIssueGroup: {
      /** @enum {string} */
      severity: 'BLOCKING' | 'WARNING';
      field: string;
      code: string;
      issue_count: number;
      line_count: number;
      /** @description The first row numbers (at most 5) that carry this issue, ascending. */
      first_rows: number[];
    };
    CarrierStatementIssueTally: {
      line_count: number;
      issue_count: number;
    };
    CarrierStatementValidation: {
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      revision: number;
      /** @enum {string} */
      status: 'STAGED' | 'BLOCKED';
      promotable: boolean;
      blocking_reasons: (
        | 'LINE_ERRORS'
        | 'BATCH_MISMATCH'
        | 'BATCH_UNVERIFIABLE'
        | 'LINES_UNACCOUNTED'
      )[];
      lines: {
        /** @description Lines recorded when the file was imported. */
        declared: number;
        stored: number;
        valid: number;
        warning: number;
        error: number;
        /** @description Blank records between data lines that the CSV reader skipped. */
        blank_rows_skipped: number;
        /** @description Every declared line is stored with the recorded status, and the ERROR lines are exactly the lines with a blocking issue. */
        accounted: boolean;
      };
      batches: {
        total: number;
        matched: number;
        mismatch: number;
        unverifiable: number;
      };
      blocking: components['schemas']['CarrierStatementIssueTally'];
      non_blocking: components['schemas']['CarrierStatementIssueTally'];
      /** @description Every stored issue grouped by severity, field and code; blocking first. */
      issues: components['schemas']['CarrierStatementIssueGroup'][];
    };
    CarrierStatementValidationResponse: {
      data: components['schemas']['CarrierStatementValidation'];
      meta: components['schemas']['Meta'];
    };
    CarrierStatementValidationIssueLine: {
      row_number: number;
      /** @enum {string} */
      status: 'WARNING' | 'ERROR';
      /** @description The line's issues that match every filter, in stored order. */
      issues: components['schemas']['CarrierStatementLineIssue'][];
    };
    CarrierStatementValidationIssueListResponse: {
      data: {
        /** Format: uuid */
        import_id: string;
        items: components['schemas']['CarrierStatementValidationIssueLine'][];
        /** @description Null on the final or empty page. */
        next_cursor: string | null;
      };
      meta: components['schemas']['Meta'];
    };
    WeightFinding: {
      row_number: number;
      waybill: string;
      /** Format: uuid */
      shipment_id: string;
      /** @enum {string} */
      outcome: 'WEIGHT_SUSPECTED';
      /** @description The weight the carrier charged, in grams. */
      carrier_weight_g: number;
      /** @description The weight the shop declared on the shipment, in grams. */
      declared_weight_g: number;
      /** @description Carrier weight minus declared weight, in grams; a suspicion only, no money. */
      excess_weight_g: number;
    };
    WeightCheckCounts: {
      WITHIN_DECLARED: number;
      WEIGHT_SUSPECTED: number;
      NO_SHIPMENT: number;
      UNVERIFIABLE: number;
    };
    WeightCheck: {
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      line_count: number;
      counts: components['schemas']['WeightCheckCounts'];
      /** @description The first 100 WEIGHT_SUSPECTED results, in row order. */
      findings: components['schemas']['WeightFinding'][];
      findings_truncated: boolean;
      /** Format: uuid */
      checked_by: string;
      /** Format: date-time */
      checked_at: string;
    };
    WeightCheckResponse: {
      data: components['schemas']['WeightCheck'];
      meta: components['schemas']['Meta'];
    };
    CarrierStatementPromotionRequest: {
      /** Format: uuid */
      period_id: string;
    };
    CarrierStatementPromotedBatch: {
      /** Format: uuid */
      settlement_batch_id: string;
      external_batch_ref: string;
      line_count: number;
      carrier_reported_amount_vnd: number;
      /** @enum {string} */
      outcome: 'CREATED' | 'SUPERSEDED';
      /** Format: uuid */
      superseded_import_id: string | null;
    };
    CarrierStatementPromotion: {
      /** Format: uuid */
      import_id: string;
      revision: number;
      /** Format: uuid */
      period_id: string;
      /** Format: uuid */
      raw_source_file_id: string | null;
      /** Format: uuid */
      promoted_by: string;
      /** Format: date-time */
      promoted_at: string;
      batches: components['schemas']['CarrierStatementPromotedBatch'][];
    };
    CarrierStatementPromotionResponse: {
      data: components['schemas']['CarrierStatementPromotion'];
      meta: components['schemas']['Meta'];
    };
    StatementWaybillMatch: {
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      normalization_version: number;
      line_count: number;
      /** @description Stored results per status; they add up to line_count. */
      counts: {
        MATCHED: number;
        NO_MATCH: number;
        AMBIGUOUS: number;
      };
      /** Format: uuid */
      matched_by: string;
      /** Format: date-time */
      matched_at: string;
    };
    StatementWaybillMatchResponse: {
      data: components['schemas']['StatementWaybillMatch'];
      meta: components['schemas']['Meta'];
    };
    StatementWaybillMatchLine: {
      row_number: number;
      /** @description The normalized waybill of the line (normalization version of the run). */
      waybill: string;
      /** @enum {string} */
      rule: 'PRIMARY_EXACT' | 'SECONDARY_EXACT';
      /** @enum {string} */
      status: 'MATCHED' | 'NO_MATCH' | 'AMBIGUOUS';
      /**
       * @description Null when MATCHED.
       * @enum {string|null}
       */
      reason: 'NO_CANDIDATE' | 'NO_SOURCE_ORDER_ID' | 'AMBIGUOUS_CANDIDATES' | null;
      /**
       * Format: uuid
       * @description The matched shipment; null when the line is not MATCHED or the shipment is outside the caller's order read scope.
       */
      shipment_id: string | null;
      /** @description False only when a matched shipment is withheld as outside the caller's scope. */
      shipment_in_scope: boolean;
    };
    StatementWaybillMatchLinePage: {
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      items: components['schemas']['StatementWaybillMatchLine'][];
      next_cursor: string | null;
    };
    StatementWaybillMatchLineResponse: {
      data: components['schemas']['StatementWaybillMatchLinePage'];
      meta: components['schemas']['Meta'];
    };
    ClaimPolicy: {
      /** Format: uuid */
      id: string;
      carrier_code: components['schemas']['ClaimPolicyCarrier'];
      claim_category: components['schemas']['ClaimPolicyCategory'];
      version: number;
      status: components['schemas']['ClaimPolicyStatus'];
      trigger_event: components['schemas']['ClaimPolicyTrigger'];
      deadline_days: number;
      evidence_requirements: components['schemas']['ClaimPolicyEvidence'][];
      source_reference: string;
      /** Format: date */
      effective_from: string;
      /** Format: date */
      effective_to: string | null;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
      /** Format: uuid */
      submitted_by: string | null;
      /** Format: date-time */
      submitted_at: string | null;
      /** Format: uuid */
      reviewed_by: string | null;
      /** Format: date-time */
      reviewed_at: string | null;
      review_note: string | null;
    };
    ClaimPolicyResponse: {
      data: components['schemas']['ClaimPolicy'];
      meta: components['schemas']['Meta'];
    };
    ClaimSubmitInput: {
      /** @constant */
      confirm: true;
    };
    ClaimSubmission: {
      /** Format: uuid */
      submission_id: string;
      /** Format: uuid */
      claim_id: string;
      /** @enum {string} */
      claim_status: 'SUBMITTED';
      /** @enum {string} */
      mode: 'CONFIRMED';
      /** @enum {string} */
      carrier_status: 'MANUAL_REQUIRED';
      /** Format: uuid */
      submitted_by: string;
      /** Format: date-time */
      submitted_at: string;
    };
    ClaimSubmissionResponse: {
      data: components['schemas']['ClaimSubmission'];
      meta: {
        correlation_id: string;
        replayed: boolean;
      };
    };
    /** @enum {string} */
    SupportAccessPurpose:
      | 'SUPPORT_REQUEST'
      | 'ONBOARDING'
      | 'DATA_CORRECTION'
      | 'CARRIER_CONNECTION';
    /**
     * @description FEAT-SEC-02 C1. READ_ONLY admits only GET and HEAD support requests.
     * @enum {string}
     */
    SupportAccessScope: 'READ_ONLY' | 'READ_WRITE';
    SupportAccessGrantInput: {
      purpose: components['schemas']['SupportAccessPurpose'];
      duration_hours: number;
      scope?: components['schemas']['SupportAccessScope'];
    };
    SupportAccessGrant: {
      /** Format: uuid */
      id: string;
      purpose: components['schemas']['SupportAccessPurpose'];
      scope: components['schemas']['SupportAccessScope'];
      /** @enum {string} */
      status: 'ACTIVE' | 'EXPIRED' | 'REVOKED';
      /** Format: uuid */
      granted_by: string;
      /** Format: date-time */
      granted_at: string;
      /** Format: date-time */
      expires_at: string;
      /** Format: uuid */
      revoked_by: string | null;
      /** Format: date-time */
      revoked_at: string | null;
    };
    SupportAccessRequestEvent: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      support_grant_id: string | null;
      /** @enum {string|null} */
      method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | null;
      /** @description The declared route, such as /api/v1/admin/shops/:merchantId/audit-logs. */
      route_template: string | null;
      /** @enum {string|null} */
      scope: 'READ_ONLY' | 'READ_WRITE' | null;
      /** @enum {string|null} */
      outcome: 'ADMITTED' | 'DENIED_READ_ONLY' | null;
      /** Format: uuid */
      actor_id: string | null;
      /** Format: date-time */
      occurred_at: string;
    };
    SupportAccessRequestPage: {
      items: components['schemas']['SupportAccessRequestEvent'][];
      page: number;
      page_size: number;
      has_more: boolean;
    };
    SupportAccessRequestResponse: {
      data: components['schemas']['SupportAccessRequestPage'];
      meta: {
        correlation_id: string;
      };
    };
    SupportAccessGrantResponse: {
      data: components['schemas']['SupportAccessGrant'];
      meta: {
        correlation_id: string;
      };
    };
    /**
     * @description AWAITING_CARRIER_REPORT when no exact-matched statement row holds the shipment; MULTIPLE_STATEMENTS when rows come from more than one statement (needs review); otherwise the reported amount compared with the expected amount.
     * @enum {string}
     */
    CodLedgerState:
      | 'AWAITING_CARRIER_REPORT'
      | 'MATCHED'
      | 'SHORT'
      | 'OVER'
      | 'MULTIPLE_STATEMENTS';
    CodLedgerEntry: {
      /** Format: uuid */
      shipment_id: string;
      tracking_code: string;
      order_code: string;
      carrier_code: components['schemas']['CarrierCode'];
      /** Format: date-time */
      delivered_at: string | null;
      /** @description COD amount the shipment carries from its source order, integer VND. */
      expected_cod_vnd: number;
      /** @description Sum of COD on the exact-matched rows of the one statement that reports the shipment, integer VND; null when no statement or more than one statement reports it (amounts from distinct statements are never summed; see statement_reports). */
      carrier_reported_cod_vnd: number | null;
      /** @description Reported minus expected, integer VND; null whenever carrier_reported_cod_vnd is null. */
      difference_vnd: number | null;
      statement_count: number;
      /** @description One entry per statement with exact-matched rows for the shipment, ordered by statement_id; empty when none. Each amount is that statement's own sum. */
      statement_reports: components['schemas']['CodLedgerStatementReport'][];
      state: components['schemas']['CodLedgerState'];
    };
    CodLedgerStatementReport: {
      /** Format: uuid */
      statement_id: string;
      /** @description Sum of COD on this statement's exact-matched rows for the shipment, integer VND. */
      carrier_reported_cod_vnd: number;
    };
    /**
     * @description Bank leg of a ledger line, independent of the carrier state. NOT_IN_BATCH: no staged settlement batch names the waybill. MULTIPLE_BATCHES: more than one does (never summed). RESTRICTED: the carrier account is outside the caller's grants. For one batch, by its live confirmed allocations against its net transfer: NO_TRANSFER_DUE (net 0 or less), AWAITING_BANK (nothing allocated), PARTIALLY_RECEIVED (less than the net), RECEIVED (at least the net).
     * @enum {string}
     */
    CodLedgerBankStatus:
      | 'NOT_IN_BATCH'
      | 'MULTIPLE_BATCHES'
      | 'RESTRICTED'
      | 'NO_TRANSFER_DUE'
      | 'AWAITING_BANK'
      | 'PARTIALLY_RECEIVED'
      | 'RECEIVED';
    CodLedgerBankBatch: {
      batch_ref: string;
      /**
       * Format: uuid
       * @description The latest STAGED carrier statement revision that carries the batch.
       */
      carrier_statement_import_id: string;
      /** @description COD minus fees of the batch's non-error lines, integer VND; may be negative. */
      net_vnd: number;
      /** @description Sum of the live confirmed bank allocations to the batch, integer VND. */
      allocated_vnd: number;
    };
    CodLedgerBankLeg: {
      /** Format: uuid */
      shipment_id: string;
      bank_status: components['schemas']['CodLedgerBankStatus'];
      /** @description Only for RECEIVED: the COD the batch's lines report for this shipment, integer VND. A partly paid batch is never prorated, so every other status gives null. */
      bank_received_cod_vnd: number | null;
      /** @description The one batch; null for NOT_IN_BATCH, MULTIPLE_BATCHES and RESTRICTED. */
      bank_batch: components['schemas']['CodLedgerBankBatch'] | null;
    };
    CodLedgerTotals: {
      shipment_count: number;
      expected_cod_vnd: number;
      /** @description Single-statement reported COD (MATCHED, SHORT, OVER). Null for AWAITING_CARRIER_REPORT and MULTIPLE_STATEMENTS rows; the total sums MATCHED, SHORT and OVER only. */
      carrier_reported_cod_vnd: number | null;
      bank_received_count: number;
      /** @description Sum of bank_received_cod_vnd of RECEIVED lines, integer VND. */
      bank_received_cod_vnd: number;
    };
    CodLedgerStateTotals: {
      state: components['schemas']['CodLedgerState'];
      totals: components['schemas']['CodLedgerTotals'];
    };
    /** @description Every line of the filtered period, not only the page, in the same snapshot. */
    CodLedgerSummary: {
      /** Format: date */
      from: string;
      /** Format: date */
      to: string;
      /** @description One row per ledger state, in CodLedgerState order. */
      states: components['schemas']['CodLedgerStateTotals'][];
      total: components['schemas']['CodLedgerTotals'];
    };
    CodLedgerListResponse: {
      data: components['schemas']['CodLedgerEntry'][];
      /** @description One bank leg per data item, in the same order (A2). */
      bank_legs: components['schemas']['CodLedgerBankLeg'][];
      /** @description Totals per ledger state; null without a period (from or to). */
      summary: components['schemas']['CodLedgerSummary'] | null;
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
    };
    /** @enum {string} */
    AuditFindingRuleCode:
      | 'D1_WEIGHT'
      | 'D2_FREIGHT'
      | 'D3_SURCHARGE'
      | 'D4_DUPLICATE'
      | 'D5_COD_MISMATCH'
      | 'D6_OVERDUE_COD'
      | 'D7_MISSING';
    /** @enum {string} */
    AuditFindingStatus:
      | 'OPEN'
      | 'CONFIRMED'
      | 'DISPUTED'
      | 'WAIVED'
      | 'CARRIED_FORWARD'
      | 'RESOLVED';
    /**
     * @description What expected and observed measure: grams for WEIGHT_G, integer VND for FEE_VND and COD_VND; STATEMENT_ROW findings (a waybill missing from statements) carry no figures.
     * @enum {string}
     */
    AuditFindingMetric: 'WEIGHT_G' | 'FEE_VND' | 'COD_VND' | 'STATEMENT_ROW';
    AuditFindingRule: {
      code: components['schemas']['AuditFindingRuleCode'];
      title: string;
      description: string;
    };
    AuditFindingStatementRow: {
      /** Format: uuid */
      statement_id: string;
      line_number: number;
      fee_type: string;
    };
    AuditFindingEvidence: {
      metric: components['schemas']['AuditFindingMetric'];
      /** @description The shipment's own figure (declared weight, quoted fee or COD amount); null when the rule has none (D4_DUPLICATE, D7_MISSING). */
      expected: number | null;
      /** @description The carrier figure from the cited statement row, else the one stored on the shipment; null when neither exists. */
      observed: number | null;
      /** @enum {string|null} */
      observed_source: 'STATEMENT_ROW' | 'SHIPMENT' | null;
      /** @description The carrier statement row the finding cites, only when it belongs to this shop and is matched to (or carries the tracking code of) this waybill; otherwise null. */
      statement_row: components['schemas']['AuditFindingStatementRow'] | null;
    };
    AuditFinding: {
      /** Format: uuid */
      finding_id: string;
      rule: components['schemas']['AuditFindingRule'];
      status: components['schemas']['AuditFindingStatus'];
      /** @description Recorded difference in integer VND (may be negative). */
      amount_vnd: number;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      resolved_at: string | null;
      evidence: components['schemas']['AuditFindingEvidence'];
    };
    ShipmentFindings: {
      /** Format: uuid */
      shipment_id: string;
      tracking_code: string;
      order_code: string;
      carrier_code: components['schemas']['CarrierCode'];
      finding_count: number;
      /** @description True when finding_count exceeds the 200 findings listed. */
      findings_truncated: boolean;
      findings: components['schemas']['AuditFinding'][];
    };
    ShipmentFindingsResponse: {
      data: components['schemas']['ShipmentFindings'];
      meta: {
        correlation_id: string;
      };
    };
    /** @enum {string} */
    AuditDiscrepancyType:
      | 'D1_WEIGHT'
      | 'D2_FREIGHT'
      | 'D3_SURCHARGE'
      | 'D4_DUPLICATE'
      | 'D5_COD_MISMATCH'
      | 'D6_OVERDUE_COD'
      | 'D7_MISSING';
    /** @enum {string} */
    AuditMoneyLevel: 'suspected' | 'verified' | 'carrier_accepted' | 'bank_received';
    AuditMoneyAmount: {
      count: number;
      /** @description Sum of the positive amounts at this level, integer VND. */
      amount_vnd: number;
    };
    AuditDashboard: {
      /** @description Statement data quality; null for a branch- or warehouse-scoped reader, because statement rows and import lines belong to a carrier account, not to a branch or warehouse. */
      data_quality: null | {
        /** @description Statement rows of the shop's carrier statements by match status. */
        statement_rows: {
          matched_exact: number;
          matched_fuzzy: number;
          unmatched: number;
          ambiguous: number;
        };
        /** @description Stored carrier statement import lines (every revision) by line status. */
        import_lines: {
          valid: number;
          warning: number;
          error: number;
        };
      };
      /** @description Every shipment status in a fixed order, zero counts included. */
      shipment_statuses: {
        status: components['schemas']['ShipmentStatus'];
        count: number;
      }[];
      /** @description Every discrepancy type in a fixed order. Open covers OPEN, CONFIRMED, DISPUTED and CARRIED_FORWARD; closed covers WAIVED and RESOLVED. */
      findings: {
        type: components['schemas']['AuditDiscrepancyType'];
        open_count: number;
        closed_count: number;
      }[];
      /** @description The four money levels, separate and never summed. suspected: OPEN discrepancies; verified: CONFIRMED, DISPUTED or CARRIED_FORWARD discrepancies; carrier_accepted: accepted amounts of ACCEPTED or CLOSED claims; bank_received: recovered claim amounts. */
      money_levels: {
        suspected: components['schemas']['AuditMoneyAmount'];
        verified: components['schemas']['AuditMoneyAmount'];
        carrier_accepted: components['schemas']['AuditMoneyAmount'];
        bank_received: components['schemas']['AuditMoneyAmount'];
      };
    };
    AuditDashboardResponse: {
      data: components['schemas']['AuditDashboard'];
      meta: components['schemas']['Meta'];
    };
    AuditDashboardStatementLineage: {
      /** Format: uuid */
      statement_row_id: string;
      /** Format: uuid */
      statement_id: string;
      line_number: number;
      fee_type: string;
      /** @enum {string} */
      match_status: 'MATCHED_EXACT' | 'MATCHED_FUZZY' | 'UNMATCHED' | 'AMBIGUOUS';
      /** Format: date */
      statement_period_start: string;
      /** Format: date */
      statement_period_end: string;
      statement_checksum: string;
      statement_status: string;
      /** Format: date-time */
      statement_created_at: string;
    };
    AuditDashboardFindingShipment: {
      /** Format: uuid */
      shipment_id: string;
      tracking_code: string;
      order_code: string;
      carrier_code: components['schemas']['CarrierCode'];
      current_status: components['schemas']['ShipmentStatus'];
      branch_id: string | null;
      warehouse_id: string | null;
      /** Format: date-time */
      delivered_at: string | null;
      /** Format: date-time */
      created_at: string;
    };
    /** @description Four separate money levels recorded on the finding case, integer VND and never summed. */
    AuditDashboardFindingCaseMoney: {
      suspected_vnd: number;
      verified_vnd: number | null;
      accepted_vnd: number | null;
      received_vnd: number | null;
    };
    /** @description Opened case for this finding (FEAT-CAS-01/02). Current finding_cases schema stores opened_by but no case owner/assignee column. */
    AuditDashboardFindingCase: {
      /** Format: uuid */
      case_id: string;
      /** @enum {string} */
      status:
        | 'SUSPECTED'
        | 'NEEDS_DATA'
        | 'INTERNALLY_VERIFIED'
        | 'DISMISSED'
        | 'READY_TO_SUBMIT'
        | 'SUBMITTED'
        | 'CARRIER_ACCEPTED_FULL'
        | 'CARRIER_ACCEPTED_PARTIAL'
        | 'CARRIER_REJECTED'
        | 'SUPPLEMENTING'
        | 'ACCEPTED_UNPAID'
        | 'PARTIALLY_RECOVERED'
        | 'RECOVERED_FULL'
        | 'CLOSED_RECOVERED'
        | 'CLOSED_UNRECOVERED';
      /** Format: uuid */
      opened_by: string;
      /** Format: date-time */
      opened_at: string;
      money_levels: components['schemas']['AuditDashboardFindingCaseMoney'];
    };
    AuditDashboardFindingClaim: {
      /** Format: uuid */
      claim_id: string;
      /** @enum {string} */
      status: 'DRAFT' | 'SUBMITTED' | 'IN_REVIEW' | 'ACCEPTED' | 'REJECTED' | 'CLOSED';
      claim_type: string;
      requested_amount_vnd: number;
      accepted_amount_vnd: number;
      recovered_amount_vnd: number;
      /** Format: date-time */
      created_at: string;
    };
    AuditDashboardFindingItem: {
      finding: components['schemas']['AuditFinding'];
      shipment: components['schemas']['AuditDashboardFindingShipment'];
      lineage: {
        statement_row: components['schemas']['AuditDashboardStatementLineage'] | null;
      };
      case: components['schemas']['AuditDashboardFindingCase'] | null;
      claims: components['schemas']['AuditDashboardFindingClaim'][];
    };
    AuditDashboardFindingsFilters: {
      /** Format: date */
      from: string | null;
      /** Format: date */
      to: string | null;
      carrier_code: components['schemas']['CarrierCode'] | null;
      type: components['schemas']['AuditDiscrepancyType'] | null;
      status: components['schemas']['AuditFindingStatus'] | null;
    };
    AuditDashboardFindingsList: {
      filters: components['schemas']['AuditDashboardFindingsFilters'];
      page: number;
      page_size: number;
      total: number;
      has_more: boolean;
      items: components['schemas']['AuditDashboardFindingItem'][];
    };
    AuditDashboardFindingsResponse: {
      data: components['schemas']['AuditDashboardFindingsList'];
      meta: components['schemas']['Meta'];
    };
    AuditDashboardFindingDetail: {
      finding: components['schemas']['AuditFinding'];
      shipment: components['schemas']['AuditDashboardFindingShipment'];
      lineage: {
        statement_row: components['schemas']['AuditDashboardStatementLineage'] | null;
      };
      case: components['schemas']['AuditDashboardFindingCase'] | null;
      claims: components['schemas']['AuditDashboardFindingClaim'][];
      sibling_finding_count: number;
      sibling_findings_truncated: boolean;
      sibling_findings: components['schemas']['AuditFinding'][];
    };
    AuditDashboardFindingDetailResponse: {
      data: components['schemas']['AuditDashboardFindingDetail'];
      meta: components['schemas']['Meta'];
    };
    ReturnCustodyEvent: {
      seq: number;
      /** @enum {string} */
      event_type: 'HANDOVER' | 'ACCESS';
      /** Format: uuid */
      actor_user_id: string;
      /**
       * Format: uuid
       * @description Holder before a handover (null for the first handover and for ACCESS).
       */
      from_user_id: string | null;
      /**
       * Format: uuid
       * @description Receiver of a handover (null for ACCESS).
       */
      to_user_id: string | null;
      /**
       * Format: date-time
       * @description Server time, millisecond precision.
       */
      occurred_at: string;
      /** @description event_hash of the previous event; null only for seq 1. */
      prev_hash: string | null;
      event_hash: string;
    };
    ReturnCustody: {
      /** Format: uuid */
      return_id: string;
      /**
       * Format: uuid
       * @description Receiver of the newest handover; null before the first handover.
       */
      current_holder_user_id: string | null;
      /** @description Every event on the page matches its seal, numbers are consecutive and each names the hash of the event before it (including the event just older than the page). */
      page_chain_intact: boolean;
      events: components['schemas']['ReturnCustodyEvent'][];
    };
    ReturnCustodyResponse: {
      data: components['schemas']['ReturnCustody'];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
        /** @description The paging anchor this page was counted under. */
        as_of_seq: number;
      };
    };
    ReturnCustodyHandoverResponse: {
      data: components['schemas']['ReturnCustodyEvent'];
      meta: {
        correlation_id: string;
        replayed: boolean;
      };
    };
    /** @enum {string} */
    CodDrillDownMatchStatus: 'MATCHED_EXACT' | 'MATCHED_FUZZY' | 'UNMATCHED' | 'AMBIGUOUS';
    CodDrillDownRule: {
      /**
       * @description The COD ledger state rule (FEAT-COD-01 D4 and D5) that produced summary.state.
       * @constant
       */
      rule_id: 'FEAT-COD-01/D5';
      /**
       * @description Only rows with this match status are a carrier report.
       * @constant
       */
      counted_match_status: 'MATCHED_EXACT';
      /** @description Linked rows the rule counted, over every linked row. */
      counted_row_count: number;
      /** @description Linked rows the rule left out (fuzzy, ambiguous or unmatched), over every linked row. */
      excluded_row_count: number;
    };
    CodDrillDownEvidence: {
      /** Format: uuid */
      carrier_account_id: string;
      /** Format: date */
      period_start: string;
      /** Format: date */
      period_end: string;
      /** @description SHA-256 of the imported statement file the row came from. */
      file_sha256: string;
      statement_status: string;
      /** Format: date-time */
      imported_at: string;
    };
    CodDrillDownSourceRow: {
      /** Format: uuid */
      statement_row_id: string;
      /** Format: uuid */
      statement_id: string;
      /** @description Line of the row in the imported statement file. */
      line_number: number;
      tracking_code: string;
      order_code: string | null;
      fee_type: string;
      /** @description COD the carrier reported on this row, integer VND. */
      cod_collected_vnd: number;
      /** Format: date */
      cod_paid_at: string | null;
      match_status: components['schemas']['CodDrillDownMatchStatus'];
      /** @description True when the rule counted this row into the summary (match_status MATCHED_EXACT). */
      counted: boolean;
      evidence: components['schemas']['CodDrillDownEvidence'];
    };
    CodDrillDown: {
      summary: components['schemas']['CodLedgerEntry'];
      rule: components['schemas']['CodDrillDownRule'];
      /** @description Statement rows of the session shop linked to the shipment by matching, oldest statement first, then line number. */
      source_rows: components['schemas']['CodDrillDownSourceRow'][];
      /** @description True when more than 200 rows are linked and only the first 200 are listed. */
      source_rows_truncated: boolean;
    };
    CodDrillDownResponse: {
      data: components['schemas']['CodDrillDown'];
      meta: {
        correlation_id: string;
      };
    };
    SettlementLineDrillDownRule: {
      /**
       * @description The line net rule, net_vnd = cod_vnd - fee_total_vnd (FEAT-BAT-01 D16).
       * @constant
       */
      rule_id: 'FEAT-BAT-01/D16';
      /** @description Fees the carrier reported on the source row, integer VND as reported (not re-added); null when the carrier left a component out. */
      fee_components: {
        base_vnd: number | null;
        surcharge_vnd: number | null;
        cod_fee_vnd: number | null;
        insurance_vnd: number | null;
        return_vnd: number | null;
        vat_vnd: number | null;
        total_vnd: number | null;
      };
    };
    SettlementLineDrillDownSource: {
      /** Format: uuid */
      import_line_id: string;
      /** @description Row of the staged statement import the line was promoted from. */
      row_number: number;
      /** @description Staged validation status of the row. */
      line_status: string;
      waybill: string | null;
      source_order_id: string | null;
      batch_ref: string | null;
      /** Format: date */
      reported_on: string | null;
      /** @description SHA-256 of the raw row as imported. */
      row_sha256: string;
    };
    SettlementLineDrillDownFile: {
      /** Format: uuid */
      import_id: string;
      revision: number;
      import_status: string;
      /** @description SHA-256 of the imported statement file. */
      file_sha256: string;
      mapping_version: number;
      normalization_version: number;
      /** Format: date-time */
      imported_at: string;
      /**
       * Format: date-time
       * @description When the import was promoted into batches; null when no promotion is recorded.
       */
      promoted_at: string | null;
      /**
       * Format: uuid
       * @description The held raw source file (FEAT-IMP-01) of the same checksum; null when none is held.
       */
      raw_source_file_id: string | null;
    };
    SettlementLineDrillDown: {
      summary: components['schemas']['SettlementBatchWaybill'];
      rule: components['schemas']['SettlementLineDrillDownRule'];
      source_line: components['schemas']['SettlementLineDrillDownSource'];
      file: components['schemas']['SettlementLineDrillDownFile'];
    };
    SettlementLineDrillDownResponse: {
      data: components['schemas']['SettlementLineDrillDown'];
      meta: {
        correlation_id: string;
      };
    };
    /**
     * @description Bank evidence of a set of shipments (the window, or one batch's shipments), independent of the carrier report (BR-BAT-01). NO_EVIDENCE: no shipment's bank leg is RECEIVED, so nothing is shown as received (DEC-009, BR-BNK-04). PARTLY_EVIDENCED: some but not all are RECEIVED. EVIDENCED: every one is RECEIVED.
     * @enum {string}
     */
    CodBankStatus: 'NO_EVIDENCE' | 'PARTLY_EVIDENCED' | 'EVIDENCED';
    CodDashboardBankStatusCount: {
      bank_status: components['schemas']['CodLedgerBankStatus'];
      shipment_count: number;
      /** @description Sum of those shipments' expected COD, integer VND. */
      expected_cod_vnd: number;
    };
    CodDashboardAmounts: {
      shipment_count: number;
      /** @description Sum of the shipments' expected COD, integer VND. */
      expected_cod_vnd: number;
      /** @description Carrier-reported COD summed over shipments one statement reports (MATCHED, SHORT, OVER), integer VND; MULTIPLE_STATEMENTS shipments are never summed. */
      carrier_reported_cod_vnd: number;
      /** @description carrier_reported_cod_vnd minus the expected COD of those same shipments, integer VND. */
      difference_vnd: number;
      /** @description Shipments without an exact-matched carrier statement row. */
      awaiting_report_count: number;
    };
    CodDashboardCarrier: {
      carrier_code: components['schemas']['CarrierCode'];
      shipment_count: number;
      /** @description Sum of the shipments' expected COD, integer VND. */
      expected_cod_vnd: number;
      /** @description Carrier-reported COD summed over shipments one statement reports (MATCHED, SHORT, OVER), integer VND; MULTIPLE_STATEMENTS shipments are never summed. */
      carrier_reported_cod_vnd: number;
      /** @description carrier_reported_cod_vnd minus the expected COD of those same shipments, integer VND. */
      difference_vnd: number;
      /** @description Shipments without an exact-matched carrier statement row. */
      awaiting_report_count: number;
    };
    CodDashboardStateCount: {
      state: components['schemas']['CodLedgerState'];
      shipment_count: number;
      expected_cod_vnd: number;
    };
    CodDashboardBatch: {
      /** Format: uuid */
      statement_id: string;
      carrier_code: components['schemas']['CarrierCode'];
      /** Format: date */
      period_start: string;
      /** Format: date */
      period_end: string;
      /** @description The carrier statement's own processing status as stored (DRAFT, RECONCILED, CLOSED). */
      statement_status: string;
      /** @description In-scope window shipments this statement reports on exact-matched rows. */
      shipment_count: number;
      /** @description COD this statement reports for those shipments only (never the statement header total, which may cover shipments outside the caller's scope or window), integer VND. */
      carrier_reported_cod_vnd: number;
      bank_status: components['schemas']['CodBankStatus'];
      /** @description Those shipments whose FEAT-COD-01 bank leg is RECEIVED. */
      bank_received_count: number;
      /** @description Sum of the RECEIVED shipments' bank-received COD (FEAT-COD-01 bank_received_cod_vnd), integer VND; null while bank_status is NO_EVIDENCE. */
      bank_received_vnd: number | null;
    };
    CodDashboard: {
      /** Format: date */
      from: string;
      /** Format: date */
      to: string;
      /** @description The normalized carrier filter, or null for all carriers. */
      carrier_code: components['schemas']['CarrierCode'] | null;
      totals: components['schemas']['CodDashboardAmounts'];
      /** @description Every window shipment counted once, whatever its carrier ledger state. */
      bank: {
        status: components['schemas']['CodBankStatus'];
        /** @description Sum of the RECEIVED shipments' bank-received COD, integer VND; null while status is NO_EVIDENCE. Never prorated from a partly paid batch. */
        received_cod_vnd: number | null;
        /** @description Window shipments whose FEAT-COD-01 bank leg is RECEIVED. */
        received_count: number;
        /** @description One entry per CodLedgerBankStatus, in the enum's order, zero counts included. */
        statuses: components['schemas']['CodDashboardBankStatusCount'][];
      };
      /** @description One entry per CodLedgerState, in the enum's order, zero counts included. */
      states: components['schemas']['CodDashboardStateCount'][];
      /** @description One entry per carrier with at least one shipment, ordered by carrier_code. */
      carriers: components['schemas']['CodDashboardCarrier'][];
      /** @description Carrier statements reporting at least one shipment of the dashboard. */
      batch_count: number;
      /** @description The 100 most recent of those statements, newest period_end first, then statement_id. */
      batches: components['schemas']['CodDashboardBatch'][];
    };
    CodDashboardResponse: {
      data: components['schemas']['CodDashboard'];
      meta: {
        correlation_id: string;
      };
    };
    ClaimPolicyEffectiveResponse: {
      data: components['schemas']['ClaimPolicy'];
      meta: {
        correlation_id: string;
        /** Format: date */
        effective_on: string;
      };
    };
    ClaimPolicyListResponse: {
      data: components['schemas']['ClaimPolicy'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
    };
    ClaimDeadline: {
      carrier_code: components['schemas']['ClaimPolicyCarrier'];
      claim_category: components['schemas']['ClaimPolicyCategory'];
      trigger_event: components['schemas']['ClaimPolicyTrigger'];
      /**
       * Format: date-time
       * @description The trigger instant in UTC.
       */
      trigger_occurred_at: string;
      /** @constant */
      time_zone: 'Asia/Ho_Chi_Minh';
      /** Format: date */
      trigger_local_date: string;
      deadline_days: number;
      /**
       * Format: date
       * @description Last local day on which the claim may be filed.
       */
      deadline_local_date: string;
      /**
       * Format: date-time
       * @description Last instant (23:59:59.999 local) of deadline_local_date, in UTC.
       */
      deadline_at: string;
      evidence_requirements: components['schemas']['ClaimPolicyEvidence'][];
      policy: {
        /** Format: uuid */
        id: string;
        version: number;
        /** Format: date */
        effective_from: string;
        /** Format: date */
        effective_to: string | null;
      };
    };
    ClaimDeadlineResponse: {
      data: components['schemas']['ClaimDeadline'];
      meta: components['schemas']['Meta'];
    };
    ClaimDeadlineRecord: {
      /** Format: uuid */
      claim_id: string;
      deadline: components['schemas']['ClaimDeadline'];
      /**
       * @description The kind of record the trigger instant was read from.
       * @enum {string}
       */
      trigger_source: 'SHIPMENT_EVENT' | 'RETURN_RECORD' | 'STATEMENT_IMPORT';
      /** @description True when deadline_at is not after evaluated_at. */
      expired: boolean;
      /** Format: date-time */
      evaluated_at: string;
    };
    ClaimDeadlineRecordResponse: {
      data: components['schemas']['ClaimDeadlineRecord'];
      meta: {
        correlation_id: string;
        changed: boolean;
      };
    };
    /** @enum {string} */
    RateZone: 'INTRA_PROVINCE' | 'INTRA_REGION' | 'ADJACENT_REGION' | 'INTER_REGION' | 'SPECIAL';
    RateBracket: {
      /** @description Inclusive upper weight bound in grams; brackets ascend strictly from 0 g. */
      up_to_g: number;
      fee_vnd: number;
    };
    /** @description Each started step_g above the last bracket adds fee_vnd. */
    RateExtraStep: {
      step_g: number;
      fee_vnd: number;
    };
    RateZoneRulesInput: {
      zone: components['schemas']['RateZone'];
      brackets: components['schemas']['RateBracket'][];
      extra_step?: components['schemas']['RateExtraStep'] | null;
    };
    RateZoneRules: {
      zone: components['schemas']['RateZone'];
      brackets: components['schemas']['RateBracket'][];
      extra_step: components['schemas']['RateExtraStep'] | null;
    };
    RateVersionInput: {
      /** Format: uuid */
      carrier_account_id: string;
      service_code: string;
      /** Format: date */
      effective_from: string;
      /** Format: date */
      effective_to?: string | null;
      /** @description Contract page or clause the rates come from. Never written to the audit log. */
      source_reference: string;
      /** @description cm3 per kg; null prices on actual weight only. */
      volumetric_divisor: number | null;
      weight_rounding_step_g: number;
      /** @description VAT in basis points (800 = 8 %). */
      vat_rate_bps: number;
      prices_include_vat: boolean;
      vat_rounding: components['schemas']['RateVatRounding'];
      zones: components['schemas']['RateZoneRulesInput'][];
    };
    /** @enum {string} */
    RateVatRounding: 'HALF_UP' | 'UP' | 'DOWN';
    RateVersion: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      carrier_account_id: string;
      service_code: string;
      version: number;
      /** @enum {string} */
      status: 'DRAFT' | 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';
      /** Format: date */
      effective_from: string;
      /** Format: date */
      effective_to: string | null;
      source_reference: string;
      volumetric_divisor: number | null;
      weight_rounding_step_g: number;
      vat_rate_bps: number;
      prices_include_vat: boolean;
      vat_rounding: components['schemas']['RateVatRounding'];
      /** @description Zones in vocabulary order, brackets ascending; extra_step is always present. */
      zones: components['schemas']['RateZoneRules'][];
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
      /** Format: uuid */
      submitted_by: string | null;
      /** Format: date-time */
      submitted_at: string | null;
      /**
       * Format: uuid
       * @description The approver or rejecter; never created_by or submitted_by (FEAT-RATE-03).
       */
      reviewed_by: string | null;
      /** Format: date-time */
      reviewed_at: string | null;
      /** @description The reject reason; null unless REJECTED. */
      review_note: string | null;
    };
    RateVersionEmptyActionInput: Record<string, never>;
    RateVersionRejectInput: {
      /** @description Why the version is rejected. The server normalizes it to NFC and then requires 1 to 500 code points, no control characters and not only whitespace (VALIDATION_ERROR, field reason); it is stored untrimmed as review_note. maxLength 2000 is only the wire bound. */
      reason: string;
    };
    RateEffectiveVersion: {
      /** Format: uuid */
      carrier_account_id: string;
      service_code: string;
      /**
       * Format: date
       * @description The calendar date coverage was decided on (the Vietnam date of `at`).
       */
      date: string;
      /** @enum {string} */
      basis: 'DATE' | 'INSTANT_VN';
      /** @enum {string} */
      coverage: 'COVERED' | 'UNCOVERED';
      /** @description The covering approved version; null exactly when coverage is UNCOVERED. */
      version: components['schemas']['RateEffectiveVersionRef'] | null;
    };
    RateEffectiveVersionRef: {
      /** Format: uuid */
      id: string;
      version: number;
      /** Format: date */
      effective_from: string;
      /** Format: date */
      effective_to: string | null;
    };
    RateEffectiveVersionResponse: {
      data: components['schemas']['RateEffectiveVersion'];
      meta: components['schemas']['Meta'];
    };
    RateVersionResponse: {
      data: components['schemas']['RateVersion'];
      meta: components['schemas']['Meta'];
    };
    /** @enum {string} */
    SettlementOpeningCarrySourceKind: 'PRIOR_CARRIER_CLOSE' | 'CARRIER_NEW_ACCOUNT_CONFIRMATION';
    SettlementOpeningCarryDiscoveryResponse: {
      data: {
        /** Format: uuid */
        id: string;
        /** @enum {string} */
        status: 'DRAFT' | 'APPROVED';
      };
      meta: components['schemas']['Meta'];
    };
    SettlementOpeningCarryInput: {
      /** Format: uuid */
      carrier_account_id: string;
      /** Format: date-time */
      first_cutoff: string;
      opening_carry_vnd?: number;
      source_kind?: components['schemas']['SettlementOpeningCarrySourceKind'];
      /**
       * Format: uuid
       * @description Current unapproved draft for this account, when submitting a correction.
       */
      supersedes_draft_id?: string;
      source_reference: string;
    };
    SettlementOpeningCarryResponse: {
      data: {
        /** Format: uuid */
        id: string;
        /** Format: uuid */
        carrier_account_id: string;
        /** Format: date-time */
        first_cutoff: string;
        opening_carry_vnd: number;
        source_kind: components['schemas']['SettlementOpeningCarrySourceKind'];
        /** @enum {string} */
        status: 'DRAFT' | 'APPROVED';
        /** Format: uuid */
        created_by: string;
        /** Format: date-time */
        created_at: string;
        /** Format: uuid */
        approved_by: string | null;
        /** Format: date-time */
        approved_at: string | null;
      };
      meta: components['schemas']['Meta'];
    };
    SettlementOpeningCarryDetailResponse: {
      data: {
        /** Format: uuid */
        id: string;
        /** Format: uuid */
        carrier_account_id: string;
        /** Format: date-time */
        first_cutoff: string;
        opening_carry_vnd: number;
        source_kind: components['schemas']['SettlementOpeningCarrySourceKind'];
        /** @enum {string} */
        status: 'DRAFT' | 'APPROVED';
        /** Format: uuid */
        created_by: string;
        /** Format: date-time */
        created_at: string;
        /** Format: uuid */
        approved_by: string | null;
        /** Format: date-time */
        approved_at: string | null;
        source_reference: components['schemas']['SettlementOpeningCarryInput']['source_reference'];
      };
      meta: components['schemas']['Meta'];
    };
    SettlementThresholdInput: {
      /**
       * Format: uuid
       * @description A carrier account of the session shop inside the caller's grants.
       */
      carrier_account_id: string;
      /** @description Whole VND. Below it the carrier remits nothing and the account's due amount carries forward. Written as a plain integer literal (no fraction or exponent). */
      minimum_remittance_vnd: number;
      /** @description Contract or carrier document and clause the threshold comes from. Leading and trailing whitespace is removed; at most 512 Unicode code points and no control characters (U+0000-U+001F, U+007F-U+009F) anywhere, with at least one other non-whitespace character. */
      source_reference: string;
      /** Format: date */
      effective_from: string;
    };
    SettlementThreshold: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      carrier_account_id: string;
      version: number;
      /** @enum {string} */
      status: 'DRAFT' | 'APPROVED';
      minimum_remittance_vnd: number;
      source_reference: string;
      /** Format: date */
      effective_from: string;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
      /** Format: uuid */
      approved_by: string | null;
      /** Format: date-time */
      approved_at: string | null;
    };
    SettlementThresholdResponse: {
      data: components['schemas']['SettlementThreshold'];
      meta: components['schemas']['Meta'];
    };
    SettlementThresholdEffectiveResponse: {
      data: components['schemas']['SettlementThreshold'] | null;
      meta: components['schemas']['Meta'];
    };
    SettlementThresholdEmptyActionInput: Record<string, never>;
    SettlementThresholdListResponse: {
      data: components['schemas']['SettlementThreshold'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
    };
    RateSimulationInput: {
      zone: components['schemas']['RateZone'];
      actual_weight_g: number;
      dimensions_cm: {
        length: number;
        width: number;
        height: number;
      } | null;
    };
    /** @description volumetric_g = ceil(L x W x H x 1000 / divisor) (null without a divisor or box size); chargeable_g = max(actual, volumetric); rounded_g = max(step, ceil(chargeable / step) x step); fee = the bracket holding rounded_g, else the last bracket plus count started extra steps. VAT on top: vat = round(fee x bps / 10000); VAT included: pre_tax = round(fee x 10000 / (10000 + bps)), vat = fee - pre_tax. DATA_INCOMPLETE carries no amount. */
    RateCalculation: {
      /** @enum {string} */
      outcome: 'CALCULATED' | 'DATA_INCOMPLETE';
      /** @enum {string|null} */
      incomplete_reason: 'ZONE_NOT_PRICED' | 'ABOVE_LAST_BRACKET' | 'AMOUNT_OUT_OF_RANGE' | null;
      volumetric_g: number | null;
      chargeable_g: number;
      rounded_g: number;
      bracket: components['schemas']['RateBracket'] | null;
      extra_steps: {
        step_g: number;
        fee_vnd: number;
        count: number;
      } | null;
      fee_vnd: number | null;
      pre_tax_vnd: number | null;
      vat_vnd: number | null;
      total_vnd: number | null;
    };
    RateSimulation: {
      rate_version: components['schemas']['RateVersion'];
      input: components['schemas']['RateSimulationInput'];
      calculation: components['schemas']['RateCalculation'];
    };
    RateSimulationResponse: {
      data: components['schemas']['RateSimulation'];
      meta: components['schemas']['Meta'];
    };
    RateTestExampleBox: {
      length: number;
      width: number;
      height: number;
    };
    RateTestExampleInput: {
      /** @description NFC, 1-120 code points, not blank, no control characters. */
      name: string;
      zone: components['schemas']['RateZone'];
      actual_weight_g: number;
      dimensions_cm?: components['schemas']['RateTestExampleBox'] | null;
      /** @description The expected total in whole VND; null when the parcel must not be priced. */
      expected_total_vnd: number | null;
    };
    RateTestExample: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      version_id: string;
      name: string;
      zone: components['schemas']['RateZone'];
      actual_weight_g: number;
      dimensions_cm: components['schemas']['RateTestExampleBox'] | null;
      expected_total_vnd: number | null;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
    };
    RateTestExampleResult: {
      example: components['schemas']['RateTestExample'];
      calculation: components['schemas']['RateCalculation'];
      passed: boolean;
    };
    RateTestExampleResponse: {
      data: components['schemas']['RateTestExampleResult'];
      meta: components['schemas']['Meta'];
    };
    RateTestExampleList: {
      items: components['schemas']['RateTestExampleResult'][];
      summary: {
        total: number;
        passed: number;
        failed: number;
      };
    };
    RateTestExampleListResponse: {
      data: components['schemas']['RateTestExampleList'];
      meta: components['schemas']['Meta'];
    };
    /** @description Whole percent; the three weights add up to exactly 100. */
    RecommendationWeight: number;
    RecommendationWeightsInput: {
      /** @description The version last read; 0 when the shop still uses the default profile. */
      expected_version: number;
      cost_weight: components['schemas']['RecommendationWeight'];
      speed_weight: components['schemas']['RecommendationWeight'];
      reliability_weight: components['schemas']['RecommendationWeight'];
    };
    RecommendationWeights: {
      /** Format: uuid */
      id: string | null;
      version: number;
      /** @enum {string} */
      source: 'DEFAULT' | 'SHOP';
      cost_weight: components['schemas']['RecommendationWeight'];
      speed_weight: components['schemas']['RecommendationWeight'];
      reliability_weight: components['schemas']['RecommendationWeight'];
      /** Format: uuid */
      created_by: string | null;
      /** Format: date-time */
      created_at: string | null;
    };
    RecommendationWeightsResponse: {
      data: components['schemas']['RecommendationWeights'];
      meta: components['schemas']['Meta'];
    };
    /**
     * @description SOURCE_ORDER files feed ingestOrderFile (FEAT-SRC-02 D14).
     * @enum {string}
     */
    RawSourceType: 'CARRIER_STATEMENT' | 'BANK_STATEMENT' | 'SOURCE_ORDER';
    RawImport: {
      /** Format: uuid */
      id: string;
      source_type: components['schemas']['RawSourceType'];
      file_name: string;
      content_type: string;
      size_bytes: number;
      sha256: string;
      /** Format: uuid */
      uploaded_by_user_id: string;
      /** Format: date-time */
      created_at: string;
    };
    RawImportRevision: {
      /** Format: uuid */
      raw_import_id: string;
      revision: number;
      /** Format: uuid */
      supersedes_raw_import_id: string | null;
      /** Format: uuid */
      superseded_by_raw_import_id: string | null;
      /** Format: uuid */
      linked_by_user_id: string | null;
      /** Format: date-time */
      linked_at: string | null;
    };
    RawImportLineage: {
      /**
       * Format: uuid
       * @description The first file of the chain (revision 1).
       */
      lineage_id: string;
      source_type: components['schemas']['RawSourceType'];
      /** Format: uuid */
      current_raw_import_id: string;
      revisions: components['schemas']['RawImportRevision'][];
    };
    RawImportLineageView: {
      /** Format: uuid */
      raw_import_id: string;
      revision: number;
      is_current: boolean;
      lineage: components['schemas']['RawImportLineage'];
    };
    RawImportLineageResponse: {
      data: components['schemas']['RawImportLineageView'];
      meta: components['schemas']['Meta'];
    };
    RawImportSupersedeInput: {
      /** Format: uuid */
      replacement_raw_import_id: string;
    };
    RawImportSupersedeResponse: {
      data: components['schemas']['RawImportLineageView'] & {
        replayed: boolean;
      };
      meta: components['schemas']['Meta'];
    };
    RawImportUploadResponse: {
      data: {
        raw_import: components['schemas']['RawImport'];
        duplicate: boolean;
      };
      meta: components['schemas']['Meta'];
    };
    RawImportDetailResponse: {
      data: {
        raw_import: components['schemas']['RawImport'];
      };
      meta: components['schemas']['Meta'];
    };
    RawImportListResponse: {
      data: {
        items: components['schemas']['RawImport'][];
        has_more: boolean;
      };
      meta: components['schemas']['Meta'];
    };
    ErrorResponse: {
      error: {
        code: string;
        message: string;
        retryable: boolean;
        /**
         * @description Next action instructed for the client (e.g. 'LOGIN' on 401 SESSION_INVALID under AC-SESS-06)
         * @example LOGIN
         */
        next_action?: string;
        fields?: {
          field?: string;
          code?: string;
          message?: string;
        }[];
      };
      meta: components['schemas']['Meta'];
    };
    Meta: {
      correlation_id: string;
    };
    /**
     * @description Template v1 canonical source-order column (FEAT-IMP-03 D3).
     * @enum {string}
     */
    SourceOrderImportField:
      | 'source_order_id'
      | 'expected_cod_vnd'
      | 'carrier_code'
      | 'waybill'
      | 'delivery_status'
      | 'status_as_of'
      | 'created_on'
      | 'delivered_on'
      | 'declared_weight_g'
      | 'declared_value_vnd'
      | 'fee_payer';
    SourceOrderImportFieldMetric: {
      field: components['schemas']['SourceOrderImportField'];
      /** @description False when the file has no column for the field; every row then counts as missing. */
      column_present: boolean;
      /** @description Rows with a non-empty cell. */
      filled: number;
      /** @description Rows with an empty or absent cell. */
      missing: number;
      /** @description Non-empty cells that fail the field format. */
      invalid: number;
    };
    SourceOrderImportIssue: {
      /** @description Data record number after the header. */
      row: number;
      /** @description A template field, or row for a problem of the whole record. */
      field: components['schemas']['SourceOrderImportField'] | 'row';
      /**
       * @description ERROR codes REQUIRED, INVALID, DUPLICATE (a source_order_id repeated in the file) and EXTRA_CELLS; WARNING code DATA_INCOMPLETE.
       * @enum {string}
       */
      code: 'REQUIRED' | 'INVALID' | 'DUPLICATE' | 'EXTRA_CELLS' | 'DATA_INCOMPLETE';
      /** @enum {string} */
      severity: 'ERROR' | 'WARNING';
    };
    SourceOrderImportProfile: {
      file_sha256: string;
      file_bytes: number;
      /** @enum {integer} */
      template_version: 1;
      /** @description True when any row has an ERROR issue; such a file must not be promoted. */
      blocked: boolean;
      row_count: number;
      /** @description Rows without any issue. */
      valid_row_count: number;
      /** @description Rows with warnings only. */
      warning_row_count: number;
      /** @description Rows with at least one ERROR. */
      error_row_count: number;
      /** @description Sum in whole VND of every valid expected_cod_vnd cell. */
      expected_cod_total_vnd: number;
      /** @description One metric per template field, in template order. */
      fields: components['schemas']['SourceOrderImportFieldMetric'][];
      issue_count: number;
      issues: components['schemas']['SourceOrderImportIssue'][];
      issues_truncated: boolean;
    };
    SourceOrderImportProfileEnvelope: {
      data: components['schemas']['SourceOrderImportProfile'];
      meta: components['schemas']['Meta'];
    };
    /** @description A staged source-order file revision (FEAT-IMP-03 A2); the tenant and storage path stay internal. */
    SourceOrderImportRevision: {
      /** Format: uuid */
      id: string;
      /** @description Per-shop revision number. */
      revision: number;
      /**
       * @description BLOCKED when any row has an ERROR issue; only a STAGED revision can be promoted later.
       * @enum {string}
       */
      status: 'STAGED' | 'BLOCKED';
      file_name: string;
      file_size_bytes: number;
      file_sha256: string;
      /** @description Template version the columns were mapped with. */
      mapping_version: number;
      /** @description Version of the cell rules applied. */
      normalization_version: number;
      row_count: number;
      valid_row_count: number;
      warning_row_count: number;
      error_row_count: number;
      /** @description Sum in whole VND of every valid expected_cod_vnd cell. */
      expected_cod_total_vnd: number;
      profile: components['schemas']['SourceOrderImportProfile'];
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
    };
    SourceOrderImportRevisionEnvelope: {
      data: components['schemas']['SourceOrderImportRevision'];
      meta: components['schemas']['Meta'];
    };
    CarrierHealth: {
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      alias: string;
      /** @enum {string} */
      environment: 'sandbox' | 'production';
      /** @enum {string} */
      status: 'HEALTHY' | 'DEGRADED' | 'DOWN' | 'STALE' | 'UNKNOWN';
      /** @description Recorded carrier calls in the window. */
      calls: number;
      /** @description Calls in the window with OUTCOME_UNKNOWN or TEMPORARILY_UNAVAILABLE. */
      failures: number;
      /** @description failures / calls, rounded to 4 decimals; null without calls in the window. */
      error_rate: number | null;
      latency_p50_ms: number | null;
      latency_p95_ms: number | null;
      /** Format: date-time */
      last_success_at: string | null;
      /** Format: date-time */
      last_failure_at: string | null;
      /** @description Seconds since the last successful call; null when none is recorded. */
      data_freshness_seconds: number | null;
    };
    CarrierHealthListResponse: {
      data: components['schemas']['CarrierHealth'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
        window_minutes: number;
        /** Format: date-time */
        evaluated_at: string;
      };
    };
    /** @enum {string} */
    ExceptionType: 'PICKUP_DELAY' | 'STUCK_IN_TRANSIT' | 'DELIVERY_FAIL' | 'STATUS_MISMATCH';
    /** @enum {string} */
    ExceptionCaseStatus:
      | 'OPEN'
      | 'ASSIGNED'
      | 'CONTACTING'
      | 'WAITING_CUSTOMER'
      | 'REATTEMPT_REQUESTED'
      | 'WAITING_REATTEMPT'
      | 'RESCUED'
      | 'RETURNING'
      | 'RETURNED'
      | 'UNRESOLVED';
    ExceptionWorkItem: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      shipment_id: string;
      tracking_code: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      /** @enum {string} */
      shipment_status:
        | 'DRAFT'
        | 'PICKING'
        | 'IN_TRANSIT'
        | 'OUT_FOR_DELIVERY'
        | 'DELIVERED'
        | 'RETURNING'
        | 'RETURNED'
        | 'CANCELLED'
        | 'LOST'
        | 'DAMAGED';
      exception_type: components['schemas']['ExceptionType'];
      status: components['schemas']['ExceptionCaseStatus'];
      /** @description Shipment COD in integer VND. */
      cod_amount: number;
      /** Format: uuid */
      assigned_to: string | null;
      /** @description The warehouse reference stored on the case (row id or code). */
      warehouse_id: string | null;
      /** @description The branch reference stored on the case (row id or code). */
      branch_id: string | null;
      /** @description Score stored by exception detection; shown, not used for ordering in A1. */
      priority_score: number;
      /** Format: date-time */
      deadline_at: string;
      /** @enum {string} */
      due_state: 'OVERDUE' | 'DUE_SOON' | 'ON_TRACK';
      /** @description Carrier events of the shipment mapped to DELIVERY_FAILED by the FEAT-TRK-03 mapping version in force at each event; unmapped raw statuses never count. */
      failed_attempts: number;
      /** Format: date-time */
      created_at: string;
    };
    ExceptionWorkboxResponse: {
      data: components['schemas']['ExceptionWorkItem'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
        /** Format: date-time */
        evaluated_at: string;
        /** @description Current producers return one entry per case in data, keyed by its id. Pass this value as version in the assignment command. Earlier responses omit this map and support display only. */
        case_versions?: {
          [key: string]: number;
        };
      };
    };
    OutboxEventSummary: {
      /** Format: uuid */
      id: string;
      /** @description Null when the stored type is not a plain event name. */
      event_type: string | null;
      /** @enum {string} */
      status: 'PENDING' | 'PROCESSING' | 'FAILED';
      /** @description Attempts in the current dispatch round as stored; an operator requeue starts a new round at 0, so it is not cumulative. */
      attempts: number;
      /** @description Row version. Every change to the event (dispatcher, worker or operator command) increases it by one; requeue and discard take it as expected_version. */
      version: number;
      /** @description True when a delivery error was recorded; its text is withheld. */
      has_error: boolean;
      /**
       * Format: uuid
       * @description The originating correlation ID in UUID form; null otherwise.
       */
      correlation_id: string | null;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      scheduled_at: string;
    };
    OutboxEventListResponse: {
      data: components['schemas']['OutboxEventSummary'][];
      meta: {
        correlation_id: string;
        /** @enum {string} */
        status: 'PENDING' | 'PROCESSING' | 'FAILED';
        page: number;
        page_size: number;
        /** @description Events in the requested status. */
        total: number;
        counts: {
          PENDING: number;
          PROCESSING: number;
          FAILED: number;
        };
      };
    };
    OutboxEventCommandRequest: {
      /** @description The version the operator saw on the dead letter (OutboxEventSummary.version). */
      expected_version: number;
    };
    OutboxEventCommandResponse: {
      data: {
        /** Format: uuid */
        id: string;
        /** @enum {string} */
        status: 'PENDING' | 'DISCARDED';
        /** @description Attempts in the current dispatch round after the command; 0 after a requeue. */
        attempts: number;
        /** @description The event's version after the command. */
        version: number;
        /** Format: date-time */
        scheduled_at: string;
      };
      meta: {
        correlation_id: string;
      };
    };
    TrackingReconciliationResponse: {
      data: {
        /** Format: uuid */
        merchant_id: string;
        /** Format: uuid */
        run_id: string;
        /** @description Waiting shipments made due now by this command. */
        expedited: number;
        /** @description Moving shipments scheduled for the first time (history backfill). */
        seeded: number;
        /** @description Shipments this run polled or skipped, at most 50. */
        claimed: number;
        /** @description New tracking events stored; a scan already stored is not counted. */
        stored: number;
        /** @description Scans with a carrier status not yet mapped, counted and not stored. */
        unmapped: number;
        /** @description Shipments whose lease another run took over; nothing of theirs was written. */
        lost: number;
        /** @description Shipments per poll outcome in this run. */
        outcomes: {
          SUCCEEDED?: number;
          FINAL?: number;
          SKIPPED?: number;
          NOT_FOUND?: number;
          REJECTED?: number;
          RATE_LIMITED?: number;
          UNAVAILABLE?: number;
          INVALID_RESPONSE?: number;
          TIMEOUT?: number;
          DEFERRED?: number;
        };
      };
      meta: {
        correlation_id: string;
      };
    };
    /** @enum {string} */
    ShipmentStatus:
      | 'DRAFT'
      | 'PICKING'
      | 'IN_TRANSIT'
      | 'OUT_FOR_DELIVERY'
      | 'DELIVERED'
      | 'RETURNING'
      | 'RETURNED'
      | 'CANCELLED'
      | 'LOST'
      | 'DAMAGED';
    ShipmentTrackingEvent: {
      /** Format: uuid */
      id: string;
      /** @description The carrier's own status text, kept as received. */
      raw_status: string;
      normalized_status: components['schemas']['ShipmentStatus'];
      /** Format: date-time */
      occurred_at: string;
      /** Format: date-time */
      received_at: string;
      /** @description How the event arrived, for example WEBHOOK or POLLING. */
      source: string;
    };
    ShipmentTracking: {
      /** Format: uuid */
      shipment_id: string;
      /** Format: uuid */
      order_id: string;
      carrier_code: components['schemas']['CarrierCode'];
      tracking_code: string;
      current_status: components['schemas']['ShipmentStatus'];
      /** @enum {string} */
      current_status_source: 'EVENT' | 'SHIPMENT_RECORD';
      /**
       * Format: date-time
       * @description occurred_at of the event that set current_status; null without events.
       */
      current_status_at: string | null;
      recorded_status: components['schemas']['ShipmentStatus'];
      freshness: {
        /** @enum {string} */
        state: 'NO_EVENTS' | 'FRESH' | 'STALE' | 'FINAL';
        /** Format: date-time */
        last_received_at: string | null;
        stale_after_hours: number;
      };
      events: components['schemas']['ShipmentTrackingEvent'][];
      events_total: number;
      events_truncated: boolean;
    };
    RoleDashboard: {
      /**
       * Format: date
       * @description The calendar day in time_zone that contains meta.evaluated_at.
       */
      business_date: string;
      /** @enum {string} */
      time_zone: 'Asia/Ho_Chi_Minh';
      /**
       * @description SHOP when every order of the shop is counted, GRANTED when only granted ones are.
       * @enum {string}
       */
      scope: 'SHOP' | 'GRANTED';
      orders: {
        created_today: number;
        /** @description Orders created from 00:00 six days before business_date up to meta.evaluated_at. */
        created_last_7_days: number;
      };
      /** @description Null without shipment:track_exceptions. */
      exceptions: components['schemas']['RoleDashboardExceptions'] | null;
      /** @description Null without shipment:receive_return. */
      returns: components['schemas']['RoleDashboardReturns'] | null;
    };
    /** @description The shop's exception cases inside the caller's scope, as the exception workbox lists them. */
    RoleDashboardExceptions: {
      /** @description Cases not RESCUED, RETURNED or UNRESOLVED. */
      open: number;
      /** @description Open cases whose deadline_at is at or before meta.evaluated_at. */
      overdue: number;
      /** @description Open cases due after meta.evaluated_at and at most 4 hours later. */
      due_soon: number;
      /** @description Cases of any status created from 00:00 of business_date up to meta.evaluated_at. */
      opened_today: number;
    };
    /** @description Returns inside the caller's scope. */
    RoleDashboardReturns: {
      /** @description The expected-returns queue total (RETURNING or RETURNED, not yet received). */
      expected: number;
      /** @description Return records received from 00:00 of business_date up to meta.evaluated_at. */
      received_today: number;
    };
    RoleDashboardResponse: {
      data: components['schemas']['RoleDashboard'];
      meta: {
        correlation_id: string;
        /** Format: date-time */
        evaluated_at: string;
      };
    };
    ShipmentTrackingResponse: {
      data: components['schemas']['ShipmentTracking'];
      meta: {
        correlation_id: string;
        /** Format: date-time */
        evaluated_at: string;
      };
    };
    ShipmentExpectedFee: {
      /** Format: uuid */
      shipment_id: string;
      carrier_code: components['schemas']['CarrierCode'];
      tracking_code: string;
      /** @enum {string} */
      status: 'CALCULATED' | 'DATA_INCOMPLETE' | 'NO_RATE' | 'RATE_AMBIGUOUS';
      reasons: (
        | 'WEIGHT_MISSING'
        | 'DIMENSIONS_INVALID'
        | 'ROUTE_UNRESOLVED'
        | 'NO_RATE_CARD'
        | 'RATE_CARD_OVERLAP'
        | 'RATE_CARD_INVALID'
        | 'NO_TIER'
        | 'TIER_OVERLAP'
        | 'TIER_INVALID'
        | 'TOO_MANY_TIERS'
        | 'ZONE_UNRESOLVED'
        | 'ZONE_NOT_PRICED'
        | 'ABOVE_LAST_BRACKET'
        | 'AMOUNT_OUT_OF_RANGE'
      )[];
      /** @description True only for a CALCULATED result from an approved effective rate version (FEAT-AUD-01 A2); a foundation rate card result is never authoritative. */
      authoritative: boolean;
      rate_card: null | {
        /** Format: uuid */
        id: string;
        version: number;
        /** Format: date */
        effective_from: string;
        /** Format: date */
        effective_to: string | null;
        volumetric_divisor: number;
      };
      /** @enum {string|null} */
      route_type: 'INTRA_PROVINCE' | 'INTER_PROVINCE' | null;
      weight: {
        /** @enum {string|null} */
        basis: 'CARRIER_CHARGED' | 'SHOP_DECLARED' | 'VOLUMETRIC' | null;
        chargeable_g: number | null;
        carrier_charged_g: number | null;
        declared_g: number | null;
        volumetric_g: number | null;
      };
      components: (
        | {
            /** @enum {string} */
            code: 'BASE_FREIGHT';
            amount: number;
            tier: {
              weight_from_g: number;
              weight_to_g: number;
              base_fee: number;
              step_fee: number;
              step_weight_g: number;
              steps: number;
            };
          }
        | {
            /** @enum {string} */
            code: 'BASE_FREIGHT';
            amount: number;
            price_vnd: number;
            rounded_g: number;
            bracket: components['schemas']['RateBracket'];
            extra_steps: {
              step_g: number;
              fee_vnd: number;
              count: number;
            } | null;
          }
        | {
            /** @enum {string} */
            code: 'VAT';
            amount: number;
            vat_rate_bps: number;
            prices_include_vat: boolean;
            /** @enum {string} */
            vat_rounding: 'HALF_UP' | 'UP' | 'DOWN';
          }
      )[];
      uncovered_components: string[];
      expected_total: number | null;
      /**
       * @description Slice A2: APPLIED when an approved version priced the shipment; otherwise why the foundation rate card result is shown. Absent in FEAT-AUD-03 and FEAT-AUD-08 results.
       * @enum {string}
       */
      rate_version_status?:
        | 'APPLIED'
        | 'NOT_GRANTED'
        | 'SERVICE_UNRESOLVED'
        | 'SERVICE_AMBIGUOUS'
        | 'UNCOVERED';
      /** @description The approved rate version used (Slice A2); null when none was applied. */
      rate_version?: null | {
        /** Format: uuid */
        id: string;
        version: number;
        service_code: string;
        /** Format: date */
        effective_from: string;
        /** Format: date */
        effective_to: string | null;
        zone: components['schemas']['RateZone'] | null;
      };
    };
    ShipmentExpectedFeeResponse: {
      data: components['schemas']['ShipmentExpectedFee'];
      meta: {
        correlation_id: string;
        /** Format: date-time */
        evaluated_at: string;
      };
    };
    AuditRun: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      shipment_id: string;
      run_number: number;
      /** Format: uuid */
      previous_run_id: string | null;
      /** @enum {string} */
      rule_set: 'EXPECTED_BASE_FREIGHT';
      /** @enum {integer} */
      rule_version: 1;
      input_snapshot_hash: string;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
      inputs: {
        shipment: {
          /** Format: uuid */
          id: string;
          tracking_code: string;
          carrier_code: components['schemas']['CarrierCode'];
          /** Format: uuid */
          carrier_account_id: string;
          /** Format: date-time */
          created_at: string;
          declared_weight_g: number;
          charged_weight_g: number | null;
          dimensions: null | {
            length: number | null;
            width: number | null;
            height: number | null;
          };
        };
        origin: {
          warehouse_id: string | null;
          province: string | null;
        };
        destination: {
          /** Format: uuid */
          order_id: string;
          province: string | null;
        };
        /** @enum {string|null} */
        route_type: 'INTRA_PROVINCE' | 'INTER_PROVINCE' | null;
      };
      rules: {
        /** @enum {string} */
        rule_set: 'EXPECTED_BASE_FREIGHT';
        /** @enum {integer} */
        rule_version: 1;
        /** Format: date */
        rate_date: string;
        rate_cards: {
          /** Format: uuid */
          id: string;
          version: number;
          /** Format: date */
          effective_from: string;
          /** Format: date */
          effective_to: string | null;
          volumetric_divisor: number;
        }[];
        tiers: {
          weight_from_g: number;
          weight_to_g: number;
          base_fee: number;
          step_fee: number;
          step_weight_g: number;
        }[];
      };
      result: components['schemas']['ShipmentExpectedFee'];
    };
    AuditRunResponse: {
      data: components['schemas']['AuditRun'];
      meta: {
        correlation_id: string;
      };
    };
    FeeDiscrepancyReport: {
      /** Format: uuid */
      shipment_id: string;
      carrier_code: components['schemas']['CarrierCode'];
      tracking_code: string;
      shipment_status: components['schemas']['ShipmentStatus'];
      /** @constant */
      authoritative: false;
      /** @description FEAT-AUD-03 A2. The VAT terms the VAT check applies; the terms are null unless status is APPLIED. */
      vat_rule: {
        /** @enum {string} */
        status: 'APPLIED' | 'NO_APPROVED_RATE' | 'RATE_VERSION_AMBIGUOUS';
        vat_rate_bps: number | null;
        prices_include_vat: boolean | null;
        /** @enum {string|null} */
        vat_rounding: 'HALF_UP' | 'UP' | 'DOWN' | null;
      };
      lines: components['schemas']['FeeDiscrepancyLine'][];
      lines_truncated: boolean;
      counts: {
        MATCHED: number;
        OVERCHARGED: number;
        UNDERCHARGED: number;
        UNVERIFIABLE: number;
      };
      suspected_overcharge_vnd: number;
      suspected_undercharge_vnd: number;
    };
    FeeDiscrepancyLine: {
      /** Format: uuid */
      import_id: string;
      import_revision: number;
      row_number: number;
      batch_ref: string | null;
      /** Format: date */
      reported_on: string | null;
      charged_weight_g: number | null;
      expected_fee: {
        /** @enum {string} */
        status: 'CALCULATED' | 'DATA_INCOMPLETE' | 'NO_RATE' | 'RATE_AMBIGUOUS';
        reasons: (
          | 'WEIGHT_MISSING'
          | 'DIMENSIONS_INVALID'
          | 'ROUTE_UNRESOLVED'
          | 'NO_RATE_CARD'
          | 'RATE_CARD_OVERLAP'
          | 'RATE_CARD_INVALID'
          | 'NO_TIER'
          | 'TIER_OVERLAP'
          | 'TIER_INVALID'
          | 'TOO_MANY_TIERS'
        )[];
        /** @enum {string|null} */
        weight_basis: 'CARRIER_CHARGED' | 'SHOP_DECLARED' | 'VOLUMETRIC' | null;
        chargeable_g: number | null;
      };
      components: {
        /** @enum {string} */
        component: 'FREIGHT' | 'SURCHARGE' | 'COD_FEE' | 'INSURANCE' | 'RETURN' | 'VAT';
        charged_vnd: number | null;
        expected_vnd: number | null;
        difference_vnd: number | null;
        /** @enum {string} */
        outcome: 'MATCHED' | 'OVERCHARGED' | 'UNDERCHARGED' | 'UNVERIFIABLE';
        /** @enum {string|null} */
        reason:
          | 'NOT_REPORTED'
          | 'EXPECTED_FEE_UNAVAILABLE'
          | 'NO_RULE'
          | 'NO_APPROVED_RATE'
          | 'RATE_VERSION_AMBIGUOUS'
          | 'VAT_BASE_INCOMPLETE'
          | null;
      }[];
    };
    FeeDiscrepancyResponse: {
      data: components['schemas']['FeeDiscrepancyReport'];
      meta: {
        correlation_id: string;
        /** Format: date-time */
        evaluated_at: string;
      };
    };
    WaybillMatch: {
      /** Format: uuid */
      carrier_account_id: string;
      normalized_waybill: string;
      /** @enum {integer} */
      normalization_version: 1;
      /** @description The trimmed source order id given, or null when none was given. */
      source_order_id: string | null;
      /**
       * @description The rule that decided. SECONDARY_EXACT only after a primary NO_MATCH.
       * @enum {string}
       */
      rule: 'PRIMARY_EXACT' | 'SECONDARY_EXACT';
      /**
       * @description Only MATCHED carries a shipment.
       * @enum {string}
       */
      status: 'MATCHED' | 'NO_MATCH' | 'AMBIGUOUS';
      /** @description Null exactly when MATCHED; otherwise why the line stays unmatched. */
      reason: null | ('NO_CANDIDATE' | 'AMBIGUOUS_CANDIDATES' | 'NO_SOURCE_ORDER_ID');
      shipment: null | {
        /** Format: uuid */
        id: string;
        /** Format: uuid */
        order_id: string;
        order_code: string;
        carrier_code: components['schemas']['CarrierCode'];
        /** @description The code as stored on the shipment. */
        tracking_code: string;
        current_status: components['schemas']['ShipmentStatus'];
      };
    };
    WaybillMatchResponse: {
      data: components['schemas']['WaybillMatch'];
      meta: {
        correlation_id: string;
      };
    };
    WaybillProcessingStatus: {
      /** Format: uuid */
      carrier_account_id: string;
      normalized_waybill: string;
      /** @enum {integer} */
      normalization_version: 1;
      /** @enum {string} */
      status: 'MATCHED' | 'SOURCE_ONLY' | 'CARRIER_ONLY' | 'AMBIGUOUS' | 'DATA_INCOMPLETE';
      /**
       * @description The FEAT-MAT-01 primary exact rule over the account's shipments.
       * @enum {string}
       */
      match_status: 'MATCHED' | 'NO_MATCH' | 'AMBIGUOUS';
      /** @description The one matched shipment when match_status is MATCHED, else null. */
      shipment: null | {
        /** Format: uuid */
        id: string;
        /** Format: uuid */
        order_id: string;
        order_code: string;
        carrier_code: components['schemas']['CarrierCode'];
        /** @description The code as stored on the shipment. */
        tracking_code: string;
        current_status: components['schemas']['ShipmentStatus'];
      };
      /** @description Statement lines of the account carrying the waybill, by import status. */
      statement_lines: {
        staged: number;
        blocked: number;
      };
    };
    WaybillProcessingStatusResponse: {
      data: components['schemas']['WaybillProcessingStatus'];
      meta: {
        correlation_id: string;
      };
    };
    StatementWaybillProcessingStatus: {
      normalized_waybill: string;
      /** @enum {string} */
      status: 'MATCHED' | 'CARRIER_ONLY' | 'AMBIGUOUS' | 'DATA_INCOMPLETE';
      first_row_number: number;
      line_count: number;
      /** @description Set only when status is MATCHED. id is null when the shipment is outside the caller's order read scope. */
      matched_shipment: null | {
        /** Format: uuid */
        id: string | null;
        in_scope: boolean;
      };
    };
    StatementWaybillProcessingStatusPage: {
      /** Format: uuid */
      import_id: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      import_status: 'STAGED' | 'BLOCKED';
      /** @enum {integer} */
      normalization_version: 1;
      items: components['schemas']['StatementWaybillProcessingStatus'][];
      next_cursor: string | null;
    };
    StatementWaybillProcessingStatusResponse: {
      data: components['schemas']['StatementWaybillProcessingStatusPage'];
      meta: components['schemas']['Meta'];
    };
    ClaimEvidenceSource: {
      /** @enum {string} */
      kind: 'RETURN_ATTACHMENT' | 'RETURN_RECORD' | 'TRACKING_EVENT' | 'CARRIER_STATEMENT_ROW';
      /** Format: uuid */
      ref_id: string;
      /**
       * Format: date-time
       * @description Upload time, return receipt time (else record creation), event occurrence or statement creation.
       */
      recorded_at: string;
    };
    ClaimEvidenceItem: {
      code: components['schemas']['ClaimPolicyEvidence'];
      available: boolean;
      /** @description The applied claim policy lists this code; false when no policy applies. */
      required: boolean;
      sources: components['schemas']['ClaimEvidenceSource'][];
      truncated: boolean;
    };
    ClaimEvidenceChecklist: {
      /** Format: uuid */
      claim_id: string;
      /** Format: uuid */
      shipment_id: string;
      claim_type: string;
      /** @enum {string} */
      claim_status: 'DRAFT' | 'SUBMITTED' | 'IN_REVIEW' | 'ACCEPTED' | 'REJECTED' | 'CLOSED';
      available_count: number;
      items: components['schemas']['ClaimEvidenceItem'][];
      completeness: components['schemas']['ClaimEvidenceCompleteness'];
    };
    ClaimEvidenceCompleteness: {
      /** @enum {string} */
      verdict: 'COMPLETE' | 'INCOMPLETE' | 'UNKNOWN';
      /**
       * @description Why no policy applies; null unless the verdict is UNKNOWN.
       * @enum {string|null}
       */
      reason:
        | 'NO_APPROVED_POLICY'
        | 'POLICY_CONFLICT'
        | 'UNSUPPORTED_CLAIM_TYPE'
        | 'UNSUPPORTED_CARRIER'
        | 'POLICY_UNREADABLE'
        | null;
      /**
       * Format: date
       * @description The Asia/Ho_Chi_Minh local day the claim was created, used to pick the policy.
       */
      policy_day: string;
      policy: null | {
        /** Format: uuid */
        id: string;
        version: number;
        /** Format: date */
        effective_from: string;
        /** Format: date */
        effective_to: string | null;
      };
      required_count: number;
      /** @description Required codes with no visible source, in checklist order. */
      missing: components['schemas']['ClaimPolicyEvidence'][];
    };
    ClaimEvidenceChecklistResponse: {
      data: components['schemas']['ClaimEvidenceChecklist'];
      meta: {
        correlation_id: string;
        /** Format: date-time */
        evaluated_at: string;
      };
    };
    ExceptionOutcomeCounts: {
      cases: number;
      open: number;
      rescued: number;
      returned: number;
      unresolved: number;
      resolved: number;
      rescue_rate_bps: number | null;
      avg_seconds_to_outcome: number | null;
    };
    ExceptionOutcomeMetrics: {
      window: {
        /** Format: date-time */
        from: string;
        /** Format: date-time */
        to: string;
      };
      totals: components['schemas']['ExceptionOutcomeCounts'] & {
        prevented_returns: number;
      };
      by_type: ({
        /** @enum {string} */
        exception_type: 'PICKUP_DELAY' | 'STUCK_IN_TRANSIT' | 'DELIVERY_FAIL' | 'STATUS_MISMATCH';
      } & components['schemas']['ExceptionOutcomeCounts'])[];
    };
    ExceptionOutcomesResponse: {
      data: components['schemas']['ExceptionOutcomeMetrics'];
      meta: {
        correlation_id: string;
        /** Format: date-time */
        evaluated_at: string;
      };
    };
    ExceptionDetectionCase: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      exception_type: 'PICKUP_DELAY' | 'STUCK_IN_TRANSIT' | 'DELIVERY_FAIL' | 'STATUS_MISMATCH';
      /** @enum {string} */
      status:
        | 'OPEN'
        | 'ASSIGNED'
        | 'CONTACTING'
        | 'WAITING_CUSTOMER'
        | 'REATTEMPT_REQUESTED'
        | 'WAITING_REATTEMPT'
        | 'RESCUED'
        | 'RETURNING'
        | 'RETURNED'
        | 'UNRESOLVED';
      /**
       * Format: date-time
       * @description Computed from the carrier occurred_at of the basis event, never from detection time.
       */
      deadline_at: string;
      /** Format: date-time */
      created_at: string;
    };
    ExceptionDetection: {
      /** Format: uuid */
      shipment_id: string;
      /** @description Canonical status of the event that occurred last; null without events. */
      basis_status: components['schemas']['ShipmentStatus'] | null;
      /** Format: date-time */
      basis_occurred_at: string | null;
      /** @description The case of the detected type (new or existing); null when no rule fires. */
      case: components['schemas']['ExceptionDetectionCase'] | null;
      /** @description True only when this request created the case. */
      opened: boolean;
    };
    ExceptionDetectionResponse: {
      data: components['schemas']['ExceptionDetection'];
      meta: {
        correlation_id: string;
        /** Format: date-time */
        evaluated_at: string;
      };
    };
    ShipmentTrackingEventPage: {
      /** Format: uuid */
      shipment_id: string;
      events: components['schemas']['ShipmentTrackingEvent'][];
      /**
       * Format: uuid
       * @description Pass as before to read the next, older page; null at the oldest event.
       */
      next_cursor: string | null;
    };
    ShipmentTrackingEventPageResponse: {
      data: components['schemas']['ShipmentTrackingEventPage'];
      meta: {
        correlation_id: string;
        page_size: number;
      };
    };
    FindingCase: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      finding_id: string;
      /**
       * @description Discrepancy-case state (STATE-MACHINES.md). A1 opens cases in SUSPECTED.
       * @enum {string}
       */
      status:
        | 'SUSPECTED'
        | 'NEEDS_DATA'
        | 'INTERNALLY_VERIFIED'
        | 'DISMISSED'
        | 'READY_TO_SUBMIT'
        | 'SUBMITTED'
        | 'CARRIER_ACCEPTED_FULL'
        | 'CARRIER_ACCEPTED_PARTIAL'
        | 'CARRIER_REJECTED'
        | 'SUPPLEMENTING'
        | 'ACCEPTED_UNPAID'
        | 'PARTIALLY_RECOVERED'
        | 'RECOVERED_FULL'
        | 'CLOSED_RECOVERED'
        | 'CLOSED_UNRECOVERED';
      /** @description Suspected amount in integer VND, taken from the finding when the case opened. */
      suspected_vnd: number;
      /** @description FEAT-CAS-02. Internally verified amount in integer VND; null until recorded. Not carrier accepted. */
      verified_vnd: number | null;
      /** @description FEAT-CAS-02. Carrier accepted amount in integer VND; null until recorded. May be unpaid. */
      accepted_vnd: number | null;
      /** @description FEAT-CAS-02. Amount actually received in integer VND, proven by bank/payment evidence (BR-BNK-04); null until a later slice records it from that evidence. */
      received_vnd: number | null;
      /** Format: uuid */
      opened_by: string;
      /** Format: date-time */
      opened_at: string;
      finding: {
        /** @enum {string} */
        type:
          | 'D1_WEIGHT'
          | 'D2_FREIGHT'
          | 'D3_SURCHARGE'
          | 'D4_DUPLICATE'
          | 'D5_COD_MISMATCH'
          | 'D6_OVERDUE_COD'
          | 'D7_MISSING'
          | 'R1_RETURN_GOODS';
        /** @enum {string} */
        status: 'OPEN' | 'CONFIRMED' | 'DISPUTED' | 'WAIVED' | 'CARRIED_FORWARD' | 'RESOLVED';
        tracking_code: string;
        /** Format: uuid */
        shipment_id: string;
      };
    };
    FindingCaseTransitionRequest: {
      /**
       * @description The case state the caller saw; a case no longer in it is not moved.
       * @enum {string}
       */
      from:
        | 'SUSPECTED'
        | 'NEEDS_DATA'
        | 'INTERNALLY_VERIFIED'
        | 'DISMISSED'
        | 'READY_TO_SUBMIT'
        | 'SUBMITTED'
        | 'CARRIER_ACCEPTED_FULL'
        | 'CARRIER_ACCEPTED_PARTIAL'
        | 'CARRIER_REJECTED'
        | 'SUPPLEMENTING'
        | 'ACCEPTED_UNPAID'
        | 'PARTIALLY_RECOVERED'
        | 'RECOVERED_FULL'
        | 'CLOSED_RECOVERED'
        | 'CLOSED_UNRECOVERED';
      /**
       * @description The decided state.
       * @enum {string}
       */
      to:
        | 'SUSPECTED'
        | 'NEEDS_DATA'
        | 'INTERNALLY_VERIFIED'
        | 'DISMISSED'
        | 'READY_TO_SUBMIT'
        | 'SUBMITTED'
        | 'CARRIER_ACCEPTED_FULL'
        | 'CARRIER_ACCEPTED_PARTIAL'
        | 'CARRIER_REJECTED'
        | 'SUPPLEMENTING'
        | 'ACCEPTED_UNPAID'
        | 'PARTIALLY_RECOVERED'
        | 'RECOVERED_FULL'
        | 'CLOSED_RECOVERED'
        | 'CLOSED_UNRECOVERED';
    };
    /** @description FEAT-CAS-02. Any non-empty subset of the two recordable money levels, each an integer literal of VND in 0..9007199254740991. suspected_vnd is not writable; received_vnd needs bank/payment evidence (BR-BNK-04) and is refused with EVIDENCE_REQUIRED. */
    FindingCaseMoneyUpdate: {
      verified_vnd?: number;
      accepted_vnd?: number;
    };
    FindingCaseRecoveryRequest: {
      /**
       * Format: uuid
       * @description The inbound bank statement line that proves the installment.
       */
      bank_line_id: string;
      amount_vnd: number;
    };
    FindingCaseRecovery: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      bank_line_id: string;
      amount_vnd: number;
      /**
       * Format: date-time
       * @description The bank line's posted time.
       */
      received_at: string;
      /** Format: uuid */
      recorded_by: string;
      /** Format: date-time */
      recorded_at: string;
    };
    FindingCaseRecoveries: {
      case: components['schemas']['FindingCase'];
      /** @description Every recovery installment of the case, oldest received first. */
      recoveries: components['schemas']['FindingCaseRecovery'][];
    };
    FindingCaseRecoveriesResponse: {
      data: components['schemas']['FindingCaseRecoveries'];
      meta: {
        correlation_id: string;
      };
    };
    FindingCaseResponse: {
      data: components['schemas']['FindingCase'];
      meta: {
        correlation_id: string;
      };
    };
    RecipientTrackingLink: {
      /** Format: uuid */
      link_id: string;
      /** Format: uuid */
      shipment_id: string;
      /** @description Shown once; the path segment of getRecipientTracking. */
      token: string;
      /** Format: date-time */
      expires_at: string;
    };
    RecipientTrackingLinkResponse: {
      data: components['schemas']['RecipientTrackingLink'];
      meta: {
        correlation_id: string;
      };
    };
    RecipientTracking: {
      carrier_code: components['schemas']['CarrierCode'];
      /** @description The waybill with all but its last four characters as '*'; fully masked up to eight. */
      tracking_code_masked: string;
      current_status: components['schemas']['ShipmentStatus'];
      /** Format: date-time */
      current_status_at: string | null;
      /** @enum {string} */
      freshness: 'NO_EVENTS' | 'FRESH' | 'STALE' | 'FINAL';
      events: {
        status: components['schemas']['ShipmentStatus'];
        /** Format: date-time */
        occurred_at: string;
      }[];
      events_truncated: boolean;
      /** Format: date-time */
      link_expires_at: string;
    };
    RecipientTrackingResponse: {
      data: components['schemas']['RecipientTracking'];
      meta: {
        correlation_id: string;
        /** Format: date-time */
        evaluated_at: string;
      };
    };
    RecipientActionRescheduleRequest: {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      type: 'RESCHEDULE';
      /** Format: date */
      delivery_date: string;
    };
    RecipientActionDeliveryInstructionsRequest: {
      /**
       * @description discriminator enum property added by openapi-typescript
       * @enum {string}
       */
      type: 'DELIVERY_INSTRUCTIONS';
      instructions: string;
    };
    RecipientActionRequest:
      | components['schemas']['RecipientActionRescheduleRequest']
      | components['schemas']['RecipientActionDeliveryInstructionsRequest'];
    RecipientAction: {
      /** Format: uuid */
      action_id: string;
      /** @enum {string} */
      type: 'RESCHEDULE' | 'DELIVERY_INSTRUCTIONS';
      /** @enum {string} */
      status: 'RECORDED';
      /**
       * Format: date
       * @description Set for RESCHEDULE only. Instructions text is never returned.
       */
      delivery_date: string | null;
      /** Format: date-time */
      created_at: string;
    };
    RecipientActionResponse: {
      data: components['schemas']['RecipientAction'];
      meta: {
        correlation_id: string;
      };
    };
    BillableEventsRecordResult: {
      /** Format: uuid */
      statement_id: string;
      /** @description Waybills whose billable event was recorded from this statement */
      billed_waybills: number;
      /** @description Billable waybills of this statement already billed from another statement */
      already_billed_waybills: number;
      /** @description Statement rows that are not an exact match on a shipment of this account */
      not_billable_rows: number;
      /** @description Events recorded by this request; 0 when repeated */
      recorded: number;
    };
    BillableEventsRecordResponse: {
      data: components['schemas']['BillableEventsRecordResult'];
      meta: {
        correlation_id: string;
      };
    };
    UsageStatementLine: {
      /** @enum {string} */
      kind: 'CHARGE' | 'WAIVER' | 'REINSTATEMENT';
      /**
       * Format: uuid
       * @description The billable event id for a CHARGE, the adjustment id otherwise
       */
      id: string;
      /** Format: date-time */
      occurred_at: string;
      /** @enum {integer} */
      units: -1 | 1;
      /** @enum {string} */
      reason_code:
        | 'FIRST_CONCLUSIVE_AUDIT'
        | 'AUDIT_REVERSED'
        | 'DUPLICATE_WAYBILL'
        | 'GOODWILL'
        | 'CORRECTION';
      waybill: string;
      /** Format: uuid */
      carrier_account_id: string;
      /**
       * Format: uuid
       * @description The charge this line is or adjusts
       */
      billable_event_id: string;
      evidence: {
        /** Format: uuid */
        statement_id: string;
        /** Format: uuid */
        statement_row_id: string;
        /** @description Null once the evidence row no longer exists */
        line_number: number | null;
        /** Format: uuid */
        shipment_id: string;
        /**
         * Format: date-time
         * @description When the charge was recorded, possibly in an earlier period
         */
        billed_at: string;
      };
      /** @description The shop's price version in effect at the charge's billed_at (an adjustment uses its charge's version); null when the charge predates every version of the shop */
      price_version: components['schemas']['UsagePriceVersion'] | null;
      /** @description units x unit_price_vnd in integer VND; null when the line is unpriced */
      amount_vnd: number | null;
    };
    UsagePriceVersion: {
      /** Format: uuid */
      id: string;
      code: string;
      /** @description Integer VND per billable unit */
      unit_price_vnd: number;
      /** Format: date-time */
      effective_from: string;
    };
    UsageStatement: {
      period: string;
      /** @enum {string} */
      timezone: 'Asia/Ho_Chi_Minh';
      /** Format: date-time */
      period_start: string;
      /**
       * Format: date-time
       * @description Exclusive
       */
      period_end: string;
      totals: {
        charged_waybills: number;
        waived: number;
        reinstated: number;
        /** @description charged_waybills - waived + reinstated; negative when older charges are waived */
        net_units: number;
        /** @description Sum of every line's amount in the period (all pages), integer VND; null when any line of the period is unpriced */
        amount_vnd: number | null;
        /** @description Lines of the period without a price version */
        unpriced_lines: number;
      };
      lines: components['schemas']['UsageStatementLine'][];
    };
    UsageStatementResponse: {
      data: components['schemas']['UsageStatement'];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
        /** @description Ledger lines in the period across all pages */
        total: number;
      };
    };
    ExpectedReturn: {
      /** Format: uuid */
      shipment_id: string;
      /** Format: uuid */
      order_id: string;
      order_code: string;
      /** @enum {string} */
      carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
      tracking_code: string;
      /** @enum {string} */
      current_status: 'RETURNING' | 'RETURNED';
      /** @description The warehouse reference stored on the shipment (row id or code). */
      warehouse_id: string | null;
      /** @description The branch reference stored on the shipment (row id or code). */
      branch_id: string | null;
      /**
       * Format: date-time
       * @description occurred_at of the earliest RETURNING event; null without one.
       */
      returning_since: string | null;
      /**
       * Format: uuid
       * @description The shop's not-yet-received return record, if one exists.
       */
      return_record_id: string | null;
      /** Format: date-time */
      expected_return_at: string | null;
    };
    ExpectedReturnListResponse: {
      data: components['schemas']['ExpectedReturn'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
        total: number;
      };
    };
    BillingAdjustmentRequest: {
      /** Format: uuid */
      billable_event_id: string;
      /** @enum {string} */
      kind: 'WAIVER' | 'REINSTATEMENT';
      /** @enum {string} */
      reason_code: 'AUDIT_REVERSED' | 'DUPLICATE_WAYBILL' | 'CORRECTION' | 'GOODWILL';
      /** @description The operator's explanation, trimmed, 10 to 500 characters (Unicode code points) without control characters; stored as the audit row's reason. A note that looks like a credential (a bearer token, a password, secret, token or API key value, or a URI with credentials) is refused with 400 VALIDATION_ERROR on note and never stored. */
      note: string;
    };
    BillingAdjustment: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      billable_event_id: string;
      waybill: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** @enum {string} */
      kind: 'WAIVER' | 'REINSTATEMENT';
      /** @enum {integer} */
      units: -1 | 1;
      /** @enum {string} */
      reason_code: 'AUDIT_REVERSED' | 'DUPLICATE_WAYBILL' | 'GOODWILL' | 'CORRECTION';
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
      /**
       * @description The charge's net units after this adjustment
       * @enum {integer}
       */
      charge_net_units: 0 | 1;
    };
    BillingAdjustmentResponse: {
      data: components['schemas']['BillingAdjustment'];
      meta: {
        correlation_id: string;
      };
    };
    CarrierPerformanceRow: {
      carrier_code: components['schemas']['CarrierCode'];
      shipments: number;
      /** @description By current status: PICKING, IN_TRANSIT and OUT_FOR_DELIVERY are in_progress; RETURNING and RETURNED are returned; LOST and DAMAGED are lost_or_damaged. */
      outcomes: {
        in_progress: number;
        delivered: number;
        returned: number;
        cancelled: number;
        lost_or_damaged: number;
      };
      settled: number;
      /** @description delivered / settled in basis points. */
      delivery_success_bps: number | null;
      /** @description returned / settled in basis points. */
      return_bps: number | null;
      /** @description Shipments with at least one exception case. */
      with_exception: number;
      /** @description with_exception / shipments in basis points. */
      exception_bps: number | null;
      cost: {
        /** @description Shipments with a carrier-charged fee. */
        charged_shipments: number;
        charged_fee_total: number;
        /** @description charged_fee_total / charged_shipments, rounded down; null without charges. */
        average_charged_fee: number | null;
        /** @description Quoted fees of the same charged shipments. */
        quoted_fee_of_charged: number;
        /** @description charged_fee_total minus quoted_fee_of_charged (negative when charged less). */
        fee_variance_total: number;
      };
    };
    CarrierPerformance: {
      /** Format: date */
      from: string;
      /** Format: date */
      to: string;
      /** @enum {string} */
      time_zone: 'Asia/Ho_Chi_Minh';
      /** @enum {string} */
      scope: 'SHOP' | 'GRANTED';
      carriers: components['schemas']['CarrierPerformanceRow'][];
    };
    ShopChangeControl: {
      expected_version: number;
      /** @enum {string} */
      reason: 'SHOP_REQUEST' | 'SECURITY_INCIDENT' | 'ACCOUNT_RECOVERY' | 'PLATFORM_REVIEW';
      note?: string | null;
    };
    ShopSecuritySettingsCommand: {
      require_mfa_all_staff: boolean;
      expected_version: number;
      /** @enum {string} */
      reason: 'SHOP_REQUEST' | 'SECURITY_INCIDENT' | 'ACCOUNT_RECOVERY' | 'PLATFORM_REVIEW';
      note?: string | null;
    };
    ShopSessionRevokeCommand: {
      /**
       * Format: uuid
       * @description Omit to sign out every user of the shop
       */
      user_id?: string | null;
      expected_version: number;
      /** @enum {string} */
      reason: 'SHOP_REQUEST' | 'SECURITY_INCIDENT' | 'ACCOUNT_RECOVERY' | 'PLATFORM_REVIEW';
      note?: string | null;
    };
    ShopSecurityUser: {
      /** Format: uuid */
      user_id: string;
      full_name: string;
      role: string;
      status: string;
      mfa_active: boolean;
      mfa_enrollment_required: boolean;
      active_sessions: number;
    };
    /** @enum {string} */
    ShopCapabilityId:
      | 'CARRIER_PERFORMANCE_READ'
      | 'COD_BANK_RECONCILIATION'
      | 'AUTO_ROUTING'
      | 'BULK_IMPORT'
      | 'DATA_EXPORT'
      | 'CLAIMS';
    /** @enum {string} */
    ShopChangeReason: 'SHOP_REQUEST' | 'PLATFORM_REVIEW' | 'TRIAL';
    ShopCapabilityState: {
      capability_id: components['schemas']['ShopCapabilityId'];
      enabled: boolean;
      default_enabled: boolean;
      /** @enum {string} */
      source: 'default' | 'explicit';
      version: number;
      override: {
        enabled: boolean;
        /** Format: date-time */
        effective_until: string | null;
        lapsed: boolean;
      } | null;
    };
    ShopCapabilityCommand: {
      enabled: boolean;
      expected_version: number;
      reason: components['schemas']['ShopChangeReason'];
      note: string;
      /**
       * Format: date-time
       * @description Future instant, at most one year ahead. After it the capability default applies again.
       */
      effective_until?: string | null;
    };
    ShopCapabilityListResponse: {
      data: {
        /** Format: uuid */
        merchant_id: string;
        shop_name: string;
        capabilities: components['schemas']['ShopCapabilityState'][];
      };
      meta: {
        correlation_id: string;
      };
    };
    ShopCapabilityResponse: {
      data: {
        /** Format: uuid */
        merchant_id: string;
        shop_name: string;
        capability: components['schemas']['ShopCapabilityState'];
      };
      meta: {
        correlation_id: string;
      };
    };
    /** @description Null is unlimited. max_active_users counts active users plus pending, unexpired invitations. */
    ShopLimitValues: {
      max_active_users: number | null;
      max_warehouses: number | null;
      max_branches: number | null;
      max_carrier_accounts: number | null;
    };
    ShopLimitUsage: {
      max_active_users: number;
      max_warehouses: number;
      max_branches: number;
      max_carrier_accounts: number;
    };
    ShopLimitsCommand: {
      expected_version: number;
      reason: components['schemas']['ShopChangeReason'];
      note: string;
      limits: components['schemas']['ShopLimitValues'];
    };
    ShopLimitsResponse: {
      data: {
        /** Format: uuid */
        merchant_id: string;
        shop_name: string;
        version: number;
        limits: components['schemas']['ShopLimitValues'];
        usage: components['schemas']['ShopLimitUsage'];
      };
      meta: {
        correlation_id: string;
      };
    };
    ShopLimitStatus: {
      limit: number;
      used: number;
      reached: boolean;
    };
    ShopSecurityResponse: {
      data: {
        /** Format: uuid */
        merchant_id: string;
        shop_name: string;
        require_mfa_all_staff: boolean;
        version: number;
        users_truncated: boolean;
        users: components['schemas']['ShopSecurityUser'][];
        outcome?: {
          changed?: boolean;
          revoked_sessions_count?: number;
          factors_reset_count?: number;
        };
      };
      meta: {
        correlation_id: string;
      };
    };
    CarrierPerformanceResponse: {
      data: components['schemas']['CarrierPerformance'];
      meta: {
        correlation_id: string;
        /** Format: date-time */
        evaluated_at: string;
      };
    };
    ShipmentCancelInput: {
      /**
       * @description Explicit confirmation by the operator; anything but true is refused.
       * @constant
       */
      confirm: true;
      /** @enum {string} */
      reason_code:
        | 'CUSTOMER_REQUEST'
        | 'WRONG_INFORMATION'
        | 'OUT_OF_STOCK'
        | 'DUPLICATE'
        | 'OTHER';
    };
    ShipmentCancelRequest: {
      /** Format: uuid */
      cancel_request_id: string;
      /** Format: uuid */
      shipment_id: string;
      /** @enum {string} */
      status: 'PENDING' | 'CANCELLED' | 'REJECTED' | 'OUTCOME_UNKNOWN' | 'MANUAL_REQUIRED';
      /** @enum {string|null} */
      failure_code:
        | 'CARRIER_REJECTED'
        | 'CARRIER_UNSUPPORTED'
        | 'CARRIER_PARTNER_CONFIRMATION_REQUIRED'
        | 'CARRIER_UNAVAILABLE'
        | null;
      /** @enum {string} */
      reason_code:
        | 'CUSTOMER_REQUEST'
        | 'WRONG_INFORMATION'
        | 'OUT_OF_STOCK'
        | 'DUPLICATE'
        | 'OTHER';
      attempt: number;
      /** @enum {string} */
      shipment_status:
        | 'DRAFT'
        | 'PICKING'
        | 'IN_TRANSIT'
        | 'OUT_FOR_DELIVERY'
        | 'DELIVERED'
        | 'RETURNING'
        | 'RETURNED'
        | 'CANCELLED'
        | 'LOST'
        | 'DAMAGED';
      /** @enum {string} */
      next_action: 'RETRY_SAME_KEY_LATER' | 'NONE' | 'RETRY_SAME_KEY' | 'CANCEL_ON_CARRIER_PORTAL';
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
    };
    ShipmentCancelResponse: {
      data: components['schemas']['ShipmentCancelRequest'];
      meta: {
        correlation_id: string;
      };
    };
    ShipmentLabel: {
      /** Format: uuid */
      shipment_id: string;
      /** Format: uuid */
      order_id: string;
      order_code: string;
      carrier_code: components['schemas']['CarrierCode'];
      tracking_code: string;
      /** @description Current status as getTracking reports it (latest event, else stored). */
      status: components['schemas']['ShipmentStatus'];
      /**
       * @description SHIPDE_NORMALIZED is rendered by Ship Dễ from stored shipment, order and warehouse data; CARRIER adds the carrier's own document in carrier_document. The other fields are the normalized data in both cases.
       * @enum {string}
       */
      source: 'SHIPDE_NORMALIZED' | 'CARRIER';
      /** @description Present only when source is CARRIER. */
      carrier_document?: {
        /** @enum {string} */
        format: 'PDF' | 'ZPL' | 'PNG';
        /** @description Padded base64 of the document bytes */
        content_base64: string;
        byte_length: number;
      };
      barcode: {
        /** @enum {string} */
        symbology: 'CODE128';
        value: string;
      };
      sender: {
        /** @description Warehouse name */
        name: string;
        contact_name: string;
        phone: string;
        address_line: string;
        ward: string | null;
        district: string;
        province: string;
      };
      recipient: {
        name: string;
        /** @description Masked unless the reader holds pii:unmask */
        phone: string;
        phone_masked: boolean;
        address_line: string;
        ward: string | null;
        district: string | null;
        province: string;
      };
      /** @description Integer VND */
      cod_amount: number;
      declared_weight_g: number;
      /** Format: date-time */
      shipment_created_at: string;
    };
    ShipmentLabelResponse: {
      data: components['schemas']['ShipmentLabel'];
      meta: {
        correlation_id: string;
        /** Format: date-time */
        generated_at: string;
      };
    };
    ShipmentLabelPrintRequest: {
      shipment_ids: string[];
      /**
       * @description Overrides the sender warehouse's printer default for every label.
       * @enum {string}
       */
      paper_size?: 'A6' | 'A5' | 'A4' | 'K80';
    };
    ShipmentLabelPrintItem: {
      /** Format: uuid */
      shipment_id: string;
      /** @description 1 is the shipment's first print */
      print_number: number;
      reprint: boolean;
      /** @enum {string} */
      paper_size: 'A6' | 'A5' | 'A4' | 'K80';
      /** @enum {string} */
      paper_size_source: 'REQUEST' | 'WAREHOUSE' | 'DEFAULT';
      /** @enum {integer} */
      dpi: 203 | 300;
      /** @description The sender warehouse's printer, if one is set */
      printer_name: string | null;
      label: components['schemas']['ShipmentLabel'];
    };
    ShipmentLabelPrintResponse: {
      data: {
        /** @description In request order */
        items: components['schemas']['ShipmentLabelPrintItem'][];
      };
      meta: {
        correlation_id: string;
        /** Format: date-time */
        printed_at: string;
      };
    };
    LivenessResponse: {
      /** @enum {string} */
      status: 'ok';
      /** @example api */
      service: string;
      /** Format: date-time */
      timestamp: string;
      /** @example 123e4567-e89b-12d3-a456-426614174000 */
      correlationId: string;
    };
    SessionInfo: {
      /** Format: uuid */
      session_id: string;
      device_id: string;
      device_model?: string;
      user_agent?: string;
      /** @description SHA-256 truncated hash of IP address */
      ip_address?: string;
      /** @enum {string} */
      status: 'ACTIVE' | 'REVOKED' | 'EXPIRED' | 'INACTIVE';
      /** Format: date-time */
      last_active_at: string;
      /** Format: date-time */
      expires_at: string;
      /** Format: date-time */
      created_at: string;
      /** @description True if this is the current session making the request */
      is_current: boolean;
    };
    ListSessionsResponse: {
      data: components['schemas']['SessionInfo'][];
      meta: components['schemas']['Meta'];
    };
    RevokeSessionResponse: {
      /** Format: uuid */
      session_id: string;
      /** @enum {string} */
      status: 'REVOKED';
      message: string;
    };
    RevokeAllSessionsRequest: {
      /** @default false */
      include_current: boolean;
    };
    RevokeAllSessionsResponse: {
      revoked_count: number;
      message: string;
    };
    HeartbeatSessionResponse: {
      /** Format: uuid */
      session_id: string;
      /** Format: date-time */
      last_active_at: string;
    };
    ReadinessResponse: {
      /** @enum {string} */
      status: 'ok' | 'error';
      /** @example api */
      service: string;
      /** Format: date-time */
      timestamp: string;
      /** @example 123e4567-e89b-12d3-a456-426614174000 */
      correlationId: string;
      checks: {
        /** @enum {string} */
        database: 'up' | 'down';
        /** @enum {string} */
        redis: 'up' | 'down';
        /** @enum {string} */
        storage: 'up' | 'down';
      } & {
        [key: string]: 'up' | 'down';
      };
    };
    MfaStatusResponse: {
      data: {
        /** @enum {string} */
        status: 'NOT_ENROLLED' | 'PENDING' | 'ACTIVE' | 'RESET';
        required: boolean;
        recovery_codes_remaining: number;
        /** Format: date-time */
        mfa_verified_at?: string | null;
      };
      meta: components['schemas']['Meta'];
    };
    MfaSetupRequest: {
      password: string;
    };
    MfaSetupResponse: {
      data: {
        secret_key: string;
        provisioning_uri: string;
        /** Format: date-time */
        expires_at: string;
        expires_in_seconds: number;
      };
      meta: components['schemas']['Meta'];
    };
    MfaSetupVerifyRequest: {
      code: string;
    };
    MfaSetupVerifyResponse: {
      data: {
        /** @enum {string} */
        status: 'AUTHENTICATED';
        recovery_codes: string[];
        access_token: string;
        expires_in: number;
        user: components['schemas']['AuthenticatedUser'];
        merchant: components['schemas']['AuthenticatedMerchant'];
      };
      meta: components['schemas']['Meta'];
    };
    MfaChallengeVerifyRequest: {
      challenge_id: string;
      code: string;
    };
    MfaRecoveryVerifyRequest: {
      challenge_id: string;
      recovery_code: string;
    };
    MfaRecoveryVerifyResponse: {
      data: {
        /** @enum {string} */
        status: 'AUTHENTICATED';
        access_token: string;
        expires_in: number;
        recovery_codes_remaining: number;
        user: components['schemas']['AuthenticatedUser'];
        merchant: components['schemas']['AuthenticatedMerchant'];
      };
      meta: components['schemas']['Meta'];
    };
    MfaRegenerateRecoveryCodesRequest: {
      password: string;
      code: string;
    };
    MfaRegenerateRecoveryCodesResponse: {
      data: {
        recovery_codes: string[];
      };
      meta: components['schemas']['Meta'];
    };
    MfaAdminResetRequest: {
      reason: string;
    };
    MfaAdminResetResponse: {
      data: {
        /** Format: uuid */
        target_user_id: string;
        reset: boolean;
        revoked_sessions_count: number;
        message: string;
      };
      meta: components['schemas']['Meta'];
    };
    PermissionItem: {
      /** Format: uuid */
      id: string;
      code: string;
      name: string;
      description?: string | null;
      category: string;
    };
    PermissionsResponse: {
      data: {
        permissions: components['schemas']['PermissionItem'][];
        categories: string[];
      };
      meta: components['schemas']['Meta'];
    };
    RoleItem: {
      /** Format: uuid */
      id: string;
      code?: string | null;
      name: string;
      description?: string | null;
      is_system: boolean;
      /** Format: uuid */
      merchant_id?: string | null;
      permissions_count: number;
      permissions: components['schemas']['PermissionItem'][];
      user_count: number;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
    };
    RolesResponse: {
      data: {
        roles: components['schemas']['RoleItem'][];
        /** @description Whether the authenticated actor has server permission iam:manage_users to modify roles */
        can_manage_roles?: boolean;
      };
      meta: components['schemas']['Meta'];
    };
    RoleDetailResponse: {
      data: {
        role: components['schemas']['RoleItem'];
      };
      meta: components['schemas']['Meta'];
    };
    CreateRoleRequest: {
      name: string;
      description?: string | null;
      permissions: string[];
    };
    UpdateRoleRequest: {
      name?: string;
      description?: string | null;
      permissions?: string[];
    };
    DeleteRoleResponse: {
      data: {
        /** Format: uuid */
        id: string;
        deleted: boolean;
        message: string;
      };
      meta: components['schemas']['Meta'];
    };
    /** @enum {string} */
    InvitationStatus: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'CANCELLED';
    SendInvitationRequest: {
      /** Format: email */
      email?: string;
      phone?: string;
      /** @enum {string} */
      role: 'OWNER' | 'OPS_CSKH' | 'WAREHOUSE' | 'ACCOUNTANT';
      store_scopes?: string[];
      warehouse_scopes?: string[];
      carrier_account_scopes?: string[];
    };
    InvitationItem: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      merchant_id: string;
      email?: string | null;
      phone?: string | null;
      /** @enum {string} */
      role: 'OWNER' | 'OPS_CSKH' | 'WAREHOUSE' | 'ACCOUNTANT';
      store_scopes?: string[];
      warehouse_scopes?: string[];
      carrier_account_scopes?: string[];
      status: components['schemas']['InvitationStatus'];
      /** Format: uuid */
      invited_by_user_id?: string | null;
      /** Format: date-time */
      expires_at: string;
      /** Format: date-time */
      consumed_at?: string | null;
      /** Format: date-time */
      created_at: string;
    };
    SendInvitationResponse: {
      data: components['schemas']['InvitationItem'];
      meta: components['schemas']['Meta'];
    };
    ListInvitationsResponse: {
      data: components['schemas']['InvitationItem'][];
      meta: {
        total: number;
        page: number;
        limit: number;
        correlation_id: string;
      };
    };
    ResendInvitationResponse: {
      data: {
        /** Format: uuid */
        id: string;
        status: components['schemas']['InvitationStatus'];
        /** Format: date-time */
        expires_at: string;
      };
      meta: components['schemas']['Meta'];
    };
    CancelInvitationResponse: {
      data: {
        /** Format: uuid */
        id: string;
        status: components['schemas']['InvitationStatus'];
      };
      meta: components['schemas']['Meta'];
    };
    VerifyInvitationResponse: {
      data: {
        valid: boolean;
        tenant_name: string;
        role: string;
        identifier: string;
        store_scopes?: string[];
        warehouse_scopes?: string[];
      };
      meta: components['schemas']['Meta'];
    };
    AcceptInvitationRequest: {
      token: string;
      full_name: string;
      password: string;
      password_confirm?: string;
    };
    AcceptInvitationResponse: {
      data: {
        /** Format: uuid */
        user_id: string;
        email?: string | null;
        phone?: string | null;
        full_name: string;
        role: string;
        status: string;
        message: string;
      };
      meta: components['schemas']['Meta'];
    };
    UserListItem: {
      /** Format: uuid */
      id: string;
      email?: string | null;
      phone?: string | null;
      full_name: string;
      role: string;
      /** Format: uuid */
      custom_role_id?: string | null;
      custom_role?: {
        /** Format: uuid */
        id?: string;
        name?: string;
      } | null;
      store_scopes: string[];
      warehouse_scopes: string[];
      carrier_account_scopes: string[];
      status: string;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      last_active_at?: string | null;
    };
    UserListResponse: {
      data: components['schemas']['UserListItem'][];
      meta: components['schemas']['Meta'];
    };
    UserScopesResponse: {
      data: {
        /** Format: uuid */
        id: string;
        role: string;
        /** Format: uuid */
        custom_role_id?: string | null;
        store_scopes: string[];
        warehouse_scopes: string[];
        carrier_account_scopes: string[];
      };
      meta: components['schemas']['Meta'];
    };
    UpdateUserScopesRequest: {
      store_scopes?: string[];
      warehouse_scopes?: string[];
      carrier_account_scopes?: string[];
    };
    CheckScopeRequest: {
      store_id?: string;
      warehouse_id?: string;
      carrier_account_id?: string;
    };
    CheckScopeResponse: {
      data: {
        authorized: boolean;
        /** Format: uuid */
        user_id: string;
        role: string;
        store_scopes: string[];
        warehouse_scopes: string[];
        carrier_account_scopes: string[];
      };
      meta: components['schemas']['Meta'];
    };
    NotificationChannels: {
      email?: boolean;
      in_app?: boolean;
      push?: boolean;
    };
    NotificationSubscriptions: {
      delivery_fail?: boolean;
      rate_discrepancy?: boolean;
      cod_overdue?: boolean;
      claim_deadline_warning?: boolean;
      abnormal_return?: boolean;
      security_alerts?: boolean;
      create_unknown?: boolean;
    };
    NotificationPreferences: {
      channels?: components['schemas']['NotificationChannels'];
      /** @example 15 */
      digest_window_minutes?: number;
      subscriptions?: components['schemas']['NotificationSubscriptions'];
    };
    UserProfile: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      merchant_id?: string | null;
      /** Format: email */
      email?: string | null;
      /** @description Returned by GET /me only. True when the user has an email address and it is verified. */
      readonly email_usable?: boolean;
      phone?: string | null;
      /** @description True when the user has a phone and it is verified. An unverified phone receives no login or password-reset OTP. */
      readonly phone_verified?: boolean;
      /** @description Returned by PATCH /me only. True when the change sent an OTP to the new phone. */
      readonly phone_verification_sent?: boolean;
      /** @description Returned by PATCH /me only. Sessions signed out by a phone change. */
      readonly other_sessions_revoked?: number;
      full_name: string;
      role: string;
      status?: string;
      avatar_url?: string | null;
      /** @example vi */
      language: string;
      /** @example Asia/Ho_Chi_Minh */
      timezone: string;
      /** Format: uuid */
      default_warehouse_id?: string | null;
      store_scopes?: string[];
      warehouse_scopes?: string[];
      /** Format: uuid */
      custom_role_id?: string | null;
      /** @description GET /me only (FEAT-ADM-06). Effective capability on/off of the user's shop; null for shopless users or when unavailable. Hiding UI is a convenience; each module enforces CAPABILITY_DISABLED. */
      readonly capabilities?: {
        [key: string]: boolean;
      } | null;
      /** @description GET /me only (FEAT-ADM-06). Only the limits that are set; a create button shows the limit message when reached is true. */
      readonly shop_limits?: {
        [key: string]: components['schemas']['ShopLimitStatus'];
      } | null;
      notification_preferences?: components['schemas']['NotificationPreferences'];
      merchant?: {
        /** Format: uuid */
        id?: string;
        name?: string;
        lifecycle_state?: components['schemas']['ShopLifecycleState'];
      } | null;
      /** Format: date-time */
      created_at?: string;
    };
    UserPreferences: {
      /** @example vi */
      language: string;
      /** @example Asia/Ho_Chi_Minh */
      timezone: string;
      /** Format: uuid */
      default_warehouse_id?: string | null;
      notification_preferences?: components['schemas']['NotificationPreferences'];
    };
    GetMeResponse: {
      data: components['schemas']['UserProfile'];
      meta?: components['schemas']['Meta'];
    };
    UpdateMeRequest: {
      full_name?: string;
      phone?: string | null;
      avatar_url?: string | null;
      /** @enum {string} */
      language?: 'vi' | 'en';
      timezone?: string;
      /** Format: uuid */
      default_warehouse_id?: string | null;
      notification_preferences?: components['schemas']['NotificationPreferences'];
      /** @description Required to change phone unless this session verified MFA within the fresh window. */
      current_password?: string;
    };
    UpdateMeResponse: {
      data: components['schemas']['UserProfile'];
      meta?: components['schemas']['Meta'];
    };
    VerifyMyPhoneRequest: {
      otp: string;
    };
    VerifyMyPhoneResponse: {
      data: {
        phone: string;
        phone_verified: boolean;
      };
      meta?: components['schemas']['Meta'];
    };
    MyPhoneVerificationSentResponse: {
      data: {
        /** @enum {string} */
        status: 'SENT';
        /** @enum {string} */
        channel: 'phone';
        cooldown_seconds: number;
      };
      meta?: components['schemas']['Meta'];
    };
    GetPreferencesResponse: {
      data: components['schemas']['UserPreferences'];
      meta?: components['schemas']['Meta'];
    };
    UpdatePreferencesRequest: {
      /** @enum {string} */
      language?: 'vi' | 'en';
      timezone?: string;
      /** Format: uuid */
      default_warehouse_id?: string | null;
      notification_preferences?: components['schemas']['NotificationPreferences'];
    };
    UpdatePreferencesResponse: {
      data: components['schemas']['UserPreferences'];
      meta?: components['schemas']['Meta'];
    };
    ListUsersResponse: {
      data: components['schemas']['UserListItem'][];
      meta: {
        total: number;
        page: number;
        limit: number;
        total_pages: number;
        correlation_id: string;
      };
    };
    UserDetail: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      merchant_id: string;
      full_name: string;
      email?: string | null;
      phone?: string | null;
      role: string;
      /** Format: uuid */
      custom_role_id?: string | null;
      custom_role?: {
        /** Format: uuid */
        id?: string;
        name?: string;
      } | null;
      status: string;
      store_scopes: string[];
      warehouse_scopes: string[];
      carrier_account_scopes: string[];
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
      /** Format: date-time */
      last_active_at?: string | null;
    };
    UserDetailResponse: {
      data: components['schemas']['UserDetail'];
      meta: components['schemas']['Meta'];
    };
    UpdateUserRequest: {
      full_name?: string;
      role?: string;
      /** Format: uuid */
      custom_role_id?: string | null;
      store_scopes?: string[];
      warehouse_scopes?: string[];
      carrier_account_scopes?: string[];
    };
    SuspendUserRequest: {
      reason: string;
    };
    SuspendUserResponse: {
      data: {
        /** Format: uuid */
        id: string;
        status: string;
        revoked_sessions_count: number;
        message: string;
      };
      meta: components['schemas']['Meta'];
    };
    ActivateUserRequest: {
      reason?: string;
    };
    ActivateUserResponse: {
      data: {
        /** Format: uuid */
        id: string;
        status: string;
        message: string;
      };
      meta: components['schemas']['Meta'];
    };
    DeactivateUserRequest: {
      reason?: string;
    };
    DeactivateUserResponse: {
      data: {
        /** Format: uuid */
        id: string;
        status: string;
        revoked_sessions_count: number;
        message: string;
      };
      meta: components['schemas']['Meta'];
    };
    SettlementPolicyInput: {
      /**
       * Format: uuid
       * @description A carrier account of the session shop; a foreign or unknown id is 400.
       */
      carrier_account_id: string;
      /** @description Calendar days after delivery until COD becomes eligible for a batch. */
      eligibility_days_after_delivery: number;
      /** @description ISO weekdays (1 = Monday) on which the carrier closes a settlement batch. */
      batch_weekdays: number[];
      /** @description Batch close time, HH:MM in Asia/Ho_Chi_Minh. */
      batch_cutoff_time: string;
      /** @description Business days (Monday to Friday, not a listed holiday) from batch close to transfer. */
      transfer_lag_business_days: number;
      /** @description Dates on which no batch closes and no transfer day is counted. */
      holidays?: string[];
      /** @description Contract or carrier document and clause the policy comes from. Leading and trailing whitespace is removed; at most 512 Unicode code points, at least one non-space character and no control characters. */
      source_reference: string;
      /** Format: date */
      effective_from: string;
      /** Format: date */
      effective_to?: string | null;
    };
    SettlementPolicy: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      carrier_account_id: string;
      version: number;
      /** @enum {string} */
      status: 'DRAFT' | 'PENDING_REVIEW' | 'APPROVED' | 'REJECTED';
      eligibility_days_after_delivery: number;
      batch_weekdays: number[];
      batch_cutoff_time: string;
      transfer_lag_business_days: number;
      holidays: string[];
      source_reference: string;
      /** Format: date */
      effective_from: string;
      /** Format: date */
      effective_to: string | null;
      /** Format: uuid */
      created_by: string;
      /** Format: date-time */
      created_at: string;
      /** Format: uuid */
      submitted_by: string | null;
      /** Format: date-time */
      submitted_at: string | null;
      /** Format: uuid */
      reviewed_by: string | null;
      /** Format: date-time */
      reviewed_at: string | null;
      /** @description The reject reason; null unless the status is REJECTED. */
      review_note: string | null;
    };
    SettlementPolicyEmptyActionInput: Record<string, never>;
    SettlementPolicyRejectInput: {
      /** @description Why the version is rejected. The server normalizes it to NFC, then requires 1 to 500 Unicode code points, no control characters and not only whitespace (VALIDATION_ERROR on field reason otherwise); review_note keeps that NFC value untrimmed. maxLength 2000 is only the wire bound, so decomposed input that is 500 code points or fewer after NFC is accepted. */
      reason: string;
    };
    SettlementPolicyResponse: {
      data: components['schemas']['SettlementPolicy'];
      meta: components['schemas']['Meta'];
    };
    SettlementPolicyListResponse: {
      data: components['schemas']['SettlementPolicy'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
      };
    };
    MissingStatementMilestones: {
      /**
       * Format: date-time
       * @description The waybill becomes eligible for settlement.
       */
      a: string;
      /**
       * Format: date-time
       * @description The first batch close strictly after A.
       */
      b: string;
      /**
       * Format: date-time
       * @description End of the expected transfer day; from here a missing line is overdue.
       */
      c: string;
    };
    MissingStatementItem: {
      /** Format: uuid */
      shipment_id: string;
      tracking_code: string;
      /** Format: uuid */
      carrier_account_id: string;
      /** Format: date-time */
      delivered_at: string | null;
      /** @enum {string} */
      state:
        | 'NOT_ELIGIBLE'
        | 'ELIGIBLE_WAITING_BATCH'
        | 'BATCH_CLOSED_WAITING_TRANSFER'
        | 'OVERDUE_MISSING_COD_SUSPECTED'
        | 'VALID_EXCLUSION'
        | 'DATA_INCOMPLETE';
      /**
       * @description Set only for DATA_INCOMPLETE.
       * @enum {string|null}
       */
      reason_code:
        | 'NO_DELIVERY_TIME'
        | 'NO_SETTLEMENT_POLICY'
        | 'INVALID_SETTLEMENT_POLICY'
        | 'NO_BATCH_CLOSE'
        | 'NO_LOCKED_REMITTANCE'
        | null;
      /** Format: uuid */
      policy_version_id: string | null;
      milestones: components['schemas']['MissingStatementMilestones'] | null;
    };
    MissingStatementListResponse: {
      data: components['schemas']['MissingStatementItem'][];
      meta: {
        correlation_id: string;
        page: number;
        page_size: number;
        has_more: boolean;
      };
    };
    MissingStatementHistoryEntry: {
      sequence: number;
      /** Format: date-time */
      evaluated_at: string;
      /** @enum {string} */
      outcome:
        | 'NOT_ELIGIBLE'
        | 'ELIGIBLE_WAITING_BATCH'
        | 'BATCH_CLOSED_WAITING_TRANSFER'
        | 'OVERDUE_MISSING_COD_SUSPECTED'
        | 'VALID_EXCLUSION'
        | 'DATA_INCOMPLETE'
        | 'STATEMENT_RECEIVED'
        | 'SHIPMENT_NOT_DELIVERED';
      /** @enum {string|null} */
      reason_code:
        | 'NO_DELIVERY_TIME'
        | 'NO_SETTLEMENT_POLICY'
        | 'INVALID_SETTLEMENT_POLICY'
        | 'NO_BATCH_CLOSE'
        | 'NO_LOCKED_REMITTANCE'
        | null;
      policy_version_id: string | null;
      /** Format: date-time */
      milestone_a: string | null;
      /** Format: date-time */
      milestone_b: string | null;
      /** Format: date-time */
      milestone_c: string | null;
      /** Format: date-time */
      delivered_at: string | null;
      has_statement_line: boolean;
      valid_exclusion: boolean;
      causes: ('INITIAL' | 'TIME' | 'DATA' | 'POLICY')[];
    };
    MissingStatementHistory: {
      /** Format: uuid */
      shipment_id: string;
      items: components['schemas']['MissingStatementHistoryEntry'][];
      /** @description Null when there are no older evaluations. */
      next_before_sequence: number | null;
    };
    MissingStatementHistoryResponse: {
      data: components['schemas']['MissingStatementHistory'];
      meta: components['schemas']['Meta'];
    };
    SearchResultItem: {
      /** Format: uuid */
      id: string;
      /** @enum {string} */
      type: 'ORDER' | 'WAYBILL' | 'BATCH' | 'CASE' | 'TRANSACTION';
      title: string;
      subtitle: string;
      code: string;
      status: string;
      metadata?: {
        [key: string]: unknown;
      };
      url: string;
    };
    SearchResponseData: {
      query: string;
      total: number;
      items: components['schemas']['SearchResultItem'][];
    };
    SearchResponse: {
      success: boolean;
      data: components['schemas']['SearchResponseData'];
      meta: components['schemas']['Meta'];
    };
    NotificationItem: {
      /** Format: uuid */
      id: string;
      event_type: string;
      event_label: string;
      /** @enum {string} */
      severity: 'critical' | 'high' | 'medium';
      title: string;
      body: string;
      source_type: string;
      source_id: string;
      group_key: string;
      digest_count: number;
      link_path: string;
      /** @enum {string} */
      status: 'ACTIVE' | 'RESOLVED';
      /** Format: date-time */
      read_at: string | null;
      /** Format: date-time */
      resolved_at: string | null;
      /** Format: date-time */
      created_at: string;
    };
    NotificationListResponse: {
      data: {
        items: components['schemas']['NotificationItem'][];
        next_cursor: string | null;
      };
      meta: components['schemas']['Meta'];
    };
    NotificationUnreadCountResponse: {
      data: {
        unread_count: number;
      };
      meta: components['schemas']['Meta'];
    };
    NotificationReadResponse: {
      data: {
        /** Format: uuid */
        id: string;
        /** @enum {string} */
        status: 'ACTIVE' | 'RESOLVED';
        /** Format: date-time */
        read_at: string;
      };
      meta: components['schemas']['Meta'];
    };
    NotificationReadAllResponse: {
      data: {
        updated_count: number;
        /** Format: date-time */
        read_at: string;
      };
      meta: components['schemas']['Meta'];
    };
    NotificationDeliveryRecoveryItem: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      notification_id: string;
      event_type: string;
      /** @enum {string} */
      severity: 'critical' | 'high' | 'medium';
      title: string;
      recipient_email_masked: string | null;
      /** @enum {string} */
      channel: 'email';
      /** @enum {string} */
      state:
        | 'PENDING'
        | 'IN_FLIGHT'
        | 'SENT'
        | 'FAILED'
        | 'UNKNOWN'
        | 'SKIPPED_NO_VERIFIED_EMAIL'
        | 'NOT_CONFIGURED'
        | 'DEAD_LETTER';
      attempts: number;
      provider_submission_id: string | null;
      provider_message_id: string | null;
      last_error_code: string | null;
      /** Format: date-time */
      created_at: string;
      /** Format: date-time */
      updated_at: string;
    };
    NotificationDeliveryListResponse: {
      data: {
        items: components['schemas']['NotificationDeliveryRecoveryItem'][];
        next_cursor: string | null;
      };
      meta: components['schemas']['Meta'];
    };
    ExceptionRedeliveryInput: {
      version: number;
      /** @constant */
      confirmed: true;
    };
    ExceptionRedeliveryStepInput: {
      version: number;
      /** @enum {string} */
      step:
        | 'CONTACT_CARRIER'
        | 'CONFIRM_RECIPIENT'
        | 'RECORD_CARRIER_REFERENCE'
        | 'MONITOR_NEXT_ATTEMPT';
      /** @description Required for RECORD_CARRIER_REFERENCE only; trimmed, no control characters. */
      carrier_reference?: string;
    };
    ExceptionRedeliveryCloseInput: {
      /** @description The redelivery request version the caller saw. */
      version: number;
      /** @constant */
      confirmed: true;
    };
    ExceptionRedelivery: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      case_id: string;
      /** @enum {string} */
      path: 'CARRIER_COMMAND' | 'MANUAL_CHECKLIST';
      /** @enum {string} */
      status: 'PENDING_DISPATCH' | 'CHECKLIST_OPEN' | 'CHECKLIST_DONE';
      /** @enum {string|null} */
      capability_outcome:
        | 'UNSUPPORTED'
        | 'PARTNER_CONFIRMATION_REQUIRED'
        | 'TEMPORARILY_UNAVAILABLE'
        | null;
      /** @description The request version; A2 checklist ticks and the close each add one. */
      version: number;
      checklist: {
        /** @enum {string} */
        code:
          | 'CONTACT_CARRIER'
          | 'CONFIRM_RECIPIENT'
          | 'RECORD_CARRIER_REFERENCE'
          | 'MONITOR_NEXT_ATTEMPT';
        label: string;
        done: boolean;
      }[];
      carrier_reference: string | null;
      /** Format: date-time */
      closed_at: string | null;
      /** @enum {string} */
      case_status:
        | 'OPEN'
        | 'ASSIGNED'
        | 'CONTACTING'
        | 'WAITING_CUSTOMER'
        | 'REATTEMPT_REQUESTED'
        | 'WAITING_REATTEMPT'
        | 'RESCUED'
        | 'RETURNING'
        | 'RETURNED'
        | 'UNRESOLVED';
      case_version: number;
      /** Format: date-time */
      created_at: string;
      replayed: boolean;
    };
    ExceptionRedeliveryResponse: {
      data: components['schemas']['ExceptionRedelivery'];
      meta: components['schemas']['Meta'];
    };
    /** @description 409 with the case or request version, the open request id or the missing checklist steps when the code carries them. */
    ExceptionRedeliveryConflictError: components['schemas']['ErrorResponse'] & {
      error: {
        current_version?: number;
        /** Format: uuid */
        request_id?: string;
        missing_steps?: (
          | 'CONTACT_CARRIER'
          | 'CONFIRM_RECIPIENT'
          | 'RECORD_CARRIER_REFERENCE'
          | 'MONITOR_NEXT_ATTEMPT'
        )[];
      };
    };
    RedeliverNotificationDeliveryInput: {
      expected_attempt: number;
      expected_provider_submission_id: string;
      idempotency_key: string;
      /** @enum {string} */
      resolution: 'MARK_SENT' | 'RELEASE_FOR_RETRY';
      provider_message_id?: string | null;
    };
    RedeliverNotificationDeliveryResponse: {
      data: {
        /** Format: uuid */
        id: string;
        /** Format: uuid */
        notification_id: string;
        state: string;
        attempts: number;
        provider_submission_id: string | null;
        provider_message_id: string | null;
      };
      meta: components['schemas']['Meta'];
    };
    OpenReturnIssueCaseRequest: {
      /** @enum {string} */
      issue_type: 'MISSING_ITEM' | 'WRONG_ITEM' | 'DAMAGED';
    };
    ReturnIssueCase: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      return_id: string;
      /**
       * Format: uuid
       * @description The R1_RETURN_GOODS discrepancy this case opened
       */
      discrepancy_id: string;
      /** @enum {string} */
      issue_type: 'MISSING_ITEM' | 'WRONG_ITEM' | 'DAMAGED';
      /** @description The return's tracking code when the case opened */
      waybill: string;
      /** @description FEAT-COM-06 attachments of the return when the case opened, oldest first */
      evidence_attachment_ids: string[];
      /** Format: uuid */
      opened_by: string;
      /** Format: date-time */
      opened_at: string;
    };
    ReturnIssueCaseResponse: {
      /** @constant */
      success: true;
      data: components['schemas']['ReturnIssueCase'];
      meta: {
        correlation_id: string;
      };
    };
    ReturnIssueCaseReplay: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      return_id: string;
      /**
       * Format: uuid
       * @description The R1_RETURN_GOODS discrepancy this case opened
       */
      discrepancy_id: string;
      /** @enum {string} */
      issue_type: 'MISSING_ITEM' | 'WRONG_ITEM' | 'DAMAGED';
      /** @description The return's tracking code when the case opened */
      waybill: string;
      /** @description The case's stored evidence ids, oldest first, that lie inside the replaying actor's warehouse and branch scope (BR-COM06-05); empty when none does */
      evidence_attachment_ids: string[];
      /** Format: uuid */
      opened_by: string;
      /** Format: date-time */
      opened_at: string;
    };
    ReturnIssueCaseReplayResponse: {
      /** @constant */
      success: true;
      data: components['schemas']['ReturnIssueCaseReplay'];
      meta: {
        correlation_id: string;
      };
    };
    ReturnIssueCaseDiscrepancy: {
      /** Format: uuid */
      id: string;
      /** @description R1_RETURN_GOODS for every return issue case */
      type: string;
      /** @enum {string} */
      status: 'OPEN' | 'CONFIRMED' | 'DISPUTED' | 'WAIVED' | 'CARRIED_FORWARD' | 'RESOLVED';
      /** @description Discrepancy amount in VND; 0 until valued */
      amount: number;
      /** Format: date-time */
      resolved_at: string | null;
    };
    ReturnIssueCaseEvidence: {
      /** Format: uuid */
      id: string;
      mime_type: string;
      file_size: number;
      /** @description Server SHA-256 of the stored bytes (FEAT-COM-06) */
      checksum_sha256: string;
      /** @description The attachment's current status: ACTIVE, ARCHIVED or DELETED */
      status: string;
      /** Format: date-time */
      uploaded_at: string;
    };
    ReturnIssueCaseDetail: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      return_id: string;
      /** @enum {string} */
      issue_type: 'MISSING_ITEM' | 'WRONG_ITEM' | 'DAMAGED';
      /** @description The return's tracking code when the case opened */
      waybill: string;
      /** Format: uuid */
      opened_by: string;
      /** Format: date-time */
      opened_at: string;
      discrepancy: components['schemas']['ReturnIssueCaseDiscrepancy'];
      /** @description The case's evidence snapshot, in stored order, limited to the attachments inside the caller's warehouse and branch scope (BR-COM06-05); empty when none is */
      evidence: components['schemas']['ReturnIssueCaseEvidence'][];
    };
    ReturnIssueCaseListResponse: {
      /** @constant */
      success: true;
      data: components['schemas']['ReturnIssueCaseDetail'][];
      meta: {
        correlation_id: string;
      };
    };
    ReturnIssueLookup: {
      /** Format: uuid */
      return_id: string;
      waybill: string;
      /**
       * Format: date-time
       * @description When the warehouse received the return; null until then (no case can open).
       */
      received_at: string | null;
    };
    ReturnIssueLookupResponse: {
      /** @constant */
      success: true;
      data: components['schemas']['ReturnIssueLookup'];
      meta: {
        correlation_id: string;
      };
    };
    ReturnIssueCaseDetailResponse: {
      /** @constant */
      success: true;
      data: components['schemas']['ReturnIssueCaseDetail'];
      meta: {
        correlation_id: string;
      };
    };
    FormattedAttachment: {
      /** Format: uuid */
      id: string;
      merchant_id: string;
      file_name: string;
      file_size: number;
      mime_type: string;
      checksum_sha256: string;
      storage_key: string;
      entity_type: string;
      entity_id: string | null;
      branch_id: string | null;
      warehouse_id: string | null;
      uploaded_by: string;
      status: string;
      retention_days: number | null;
      expires_at: string | null;
      metadata: {
        [key: string]: unknown;
      } | null;
      created_at: string;
      updated_at: string;
    };
    AttachmentListResponse: {
      success: boolean;
      data: components['schemas']['FormattedAttachment'][];
      meta: {
        correlation_id: string;
        total: number;
        page: number;
        page_size: number;
      };
    };
    AttachmentSingleResponse: {
      success: boolean;
      data: components['schemas']['FormattedAttachment'];
      meta: {
        correlation_id?: string;
      };
    };
    CaptureReturnEvidenceRequest: {
      file_name: string;
      /** @enum {string} */
      mime_type: 'image/png';
      /** @description Base64 of the original PNG bytes */
      content_base64: string;
      /** @description Optional; must equal the SHA-256 the server computes or 400 CHECKSUM_MISMATCH */
      checksum_sha256?: string;
    };
    ReturnDirectEvidence: {
      /** Format: uuid */
      id: string;
      /** Format: uuid */
      return_id: string;
      /**
       * Format: uuid
       * @description FEAT-COM-06 attachment holding the original bytes
       */
      attachment_id: string;
      /** @description The return's tracking code at capture */
      waybill: string;
      /** Format: uuid */
      actor_user_id: string;
      /** Format: date-time */
      server_captured_at: string;
      checksum_sha256: string;
      file_size: number;
      /** @enum {string} */
      mime_type: 'image/png';
    };
    ReturnDirectEvidenceResponse: {
      /** @constant */
      success: true;
      data: components['schemas']['ReturnDirectEvidence'];
      meta: {
        correlation_id: string;
      };
    };
    ReturnDirectEvidenceListResponse: {
      /** @constant */
      success: true;
      data: components['schemas']['ReturnDirectEvidence'][];
      meta: {
        correlation_id: string;
      };
    };
    UploadAttachmentRequest: {
      file_name: string;
      /**
       * @description Compared after trimming and lower-casing and stored in canonical form. text/csv requires entity_type STATEMENT, a .csv file name, and UTF-8 CSV with literal values. XLSX also requires STATEMENT, uses a .xlsx file name, and is inspected as a bounded archive. application/pdf requires entity_type RETURN, a .pdf file name, and a passive document with a single classic cross-reference table and inspectable inline streams. Active or uninspectable content gives INVALID_FILE_TYPE with PDF_ACTIVE_CONTENT or PDF_UNINSPECTABLE on content_base64.
       * @enum {string}
       */
      mime_type:
        | 'image/png'
        | 'image/jpeg'
        | 'image/webp'
        | 'text/csv'
        | 'application/pdf'
        | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      content_base64: string;
      checksum_sha256?: string;
      /**
       * @description Compared after trimming and upper-casing; stored in canonical form.
       * @enum {string}
       */
      entity_type: 'RETURN' | 'CLAIM' | 'STATEMENT' | 'DISCREPANCY';
      /** @description Return UUID or tracking code for RETURN, claim UUID for CLAIM, carrier statement UUID for STATEMENT, or finding UUID for DISCREPANCY. */
      entity_id: string;
      branch_id?: string;
      warehouse_id?: string;
      retention_days?: number;
      metadata?: Record<string, never>;
    };
  };
  responses: {
    /** @description Export request rejected or unavailable */
    UserExportError: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/json': components['schemas']['ErrorResponse'];
      };
    };
    /** @description Canonical error */
    Error: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/json': components['schemas']['ErrorResponse'];
      };
    };
    /** @description Unauthenticated request — missing or empty authorization header (UNAUTHENTICATED under AC-SESS-19) */
    Unauthenticated: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        /**
         * @example {
         *       "error": {
         *         "code": "UNAUTHENTICATED",
         *         "message": "Vui lòng đăng nhập để tiếp tục",
         *         "retryable": false
         *       },
         *       "meta": {
         *         "correlation_id": "123e4567-e89b-12d3-a456-426614174000"
         *       }
         *     }
         */
        'application/json': components['schemas']['ErrorResponse'];
      };
    };
    /** @description Unauthorized request — missing token (UNAUTHENTICATED under AC-SESS-19) or expired/revoked/invalid session (SESSION_INVALID with next_action LOGIN under AC-SESS-06) */
    SessionInvalid: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/json': components['schemas']['ErrorResponse'];
      };
    };
    /** @description Rate limit exceeded (RATE_LIMITED) */
    RateLimited: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/json': components['schemas']['ErrorResponse'];
      };
    };
    /** @description Command accepted */
    CommandAccepted: {
      headers: {
        [name: string]: unknown;
      };
      content: {
        'application/json': components['schemas']['CommandResponse'];
      };
    };
  };
  parameters: {
    /** @description List that supports saved views. Any other key returns 404 RESOURCE_NOT_FOUND. */
    SavedViewListKey: 'warehouses' | 'branches' | 'users';
    Id: string;
    SessionId: string;
    IdempotencyKey: string;
    Page: number;
    /** @description Return record id (UUID); any other value is RESOURCE_NOT_FOUND. */
    ReturnId: string;
    PageSize: number;
  };
  requestBodies: never;
  headers: never;
  pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
  listExports: {
    parameters: {
      query?: {
        resource?: 'users' | 'warehouses' | 'audit_logs';
        status?: 'pending' | 'processing' | 'completed' | 'failed';
        limit?: number;
        /** @description next_cursor of the previous page, valid only with the same resource and status. */
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of export summaries */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExportJobListResponse'];
        };
      };
      400: components['responses']['UserExportError'];
      401: components['responses']['UserExportError'];
      403: components['responses']['UserExportError'];
      /** @description SERVICE_UNAVAILABLE (retryable) when a database read fails */
      503: components['responses']['UserExportError'];
    };
  };
  createUserCsvExport: {
    parameters: {
      query?: never;
      header?: {
        /** @description Reuse the retained job for this merchant and validated request. */
        'Idempotency-Key'?: string;
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json':
          | components['schemas']['UserCsvExportRequest']
          | components['schemas']['WarehouseCsvExportRequest']
          | components['schemas']['AuditLogCsvExportRequest'];
      };
    };
    responses: {
      /** @description Created export or the stored job in its current state on replay */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UserExportResponse'];
        };
      };
      400: components['responses']['UserExportError'];
      401: components['responses']['UserExportError'];
      403: components['responses']['UserExportError'];
      /** @description PROCESSING_TIMEOUT when the job lease expired before the file was stored */
      408: components['responses']['UserExportError'];
      /** @description IDEMPOTENCY_CONFLICT when the key belongs to a different request */
      409: components['responses']['UserExportError'];
      410: components['responses']['UserExportError'];
      /** @description SERVICE_UNAVAILABLE (retryable) when a database read fails */
      503: components['responses']['UserExportError'];
    };
  };
  getUserCsvExport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Export job details */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UserExportResponse'];
        };
      };
      400: components['responses']['UserExportError'];
      401: components['responses']['UserExportError'];
      403: components['responses']['UserExportError'];
      404: components['responses']['UserExportError'];
      /** @description SERVICE_UNAVAILABLE (retryable) when a database read fails */
      503: components['responses']['UserExportError'];
    };
  };
  downloadUserCsvExport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description UTF-8 CSV attachment with BOM */
      200: {
        headers: {
          'Content-Disposition'?: string;
          'Content-Length'?: number;
          'X-Export-Checksum'?: string;
          'x-correlation-id'?: string;
          [name: string]: unknown;
        };
        content: {
          'text/csv': string;
        };
      };
      400: components['responses']['UserExportError'];
      401: components['responses']['UserExportError'];
      403: components['responses']['UserExportError'];
      404: components['responses']['UserExportError'];
      409: components['responses']['UserExportError'];
      410: components['responses']['UserExportError'];
      /** @description SERVICE_UNAVAILABLE (retryable) when a database read fails */
      503: components['responses']['UserExportError'];
    };
  };
  listSupportRequests: {
    parameters: {
      query?: {
        status?: components['schemas']['SupportStatus'];
        context_type?: components['schemas']['SupportContext'];
        limit?: number;
        offset?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Tickets in descending creation order */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            data: components['schemas']['SupportRequestSummary'][];
          };
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  createSupportRequest: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SupportRequestCreate'];
      };
    };
    responses: {
      /** @description Ticket created or replayed */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            data: {
              /** Format: uuid */
              id: string;
            };
          };
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description IDEMPOTENCY_CONFLICT when this shop reuses an unexpired key with a different body */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  getSupportRequest: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Ticket with the description submitted by the shop */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            data: components['schemas']['SupportRequestSummary'] & {
              description: string;
            };
          };
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  listSupportReplies: {
    parameters: {
      query?: {
        limit?: number;
        offset?: number;
      };
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Replies in ascending creation order */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            data: components['schemas']['SupportReply'][];
            meta: {
              correlation_id: string;
              limit: number;
              offset: number;
            };
          };
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  addSupportReply: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SupportReplyCreate'];
      };
    };
    responses: {
      /** @description Reply created or replayed */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            data: components['schemas']['SupportReply'];
            meta: components['schemas']['Meta'];
          };
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description RESOURCE_NOT_FOUND for a missing ticket or one belonging to another shop */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description IDEMPOTENCY_CONFLICT when the key was used with another message, SUPPORT_REQUEST_RESOLVED on a resolved ticket, CONCURRENT_MODIFICATION (retryable) when a concurrent write wins twice */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  changeSupportRequestStatus: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SupportStatusChange'];
      };
    };
    responses: {
      /** @description Ticket reopened, or the original reopen replayed */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            data: components['schemas']['SupportStatusChanged'];
            meta: components['schemas']['Meta'];
          };
        };
      };
      /** @description VALIDATION_ERROR for a malformed body, INVALID_STATUS_TRANSITION for any change other than RESOLVED to OPEN */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description RESOURCE_NOT_FOUND for a missing ticket or one belonging to another shop */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description CONCURRENT_MODIFICATION when version is not the ticket's, SUPPORT_REOPEN_WINDOW_EXPIRED 14 days after resolution, IDEMPOTENCY_CONFLICT when this version was already reopened with another reason */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  grantSupportAccess: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SupportAccessGrantInput'];
      };
    };
    responses: {
      /** @description Grant recorded and active */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SupportAccessGrantResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listSupportAccessRequests: {
    parameters: {
      query?: {
        page?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of support requests */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SupportAccessRequestResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  revokeSupportAccess: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The grant, now REVOKED */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SupportAccessGrantResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getFormDraft: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Recoverable form. Slice A1 supports support_request, which needs support:request_create. */
        form_key: 'support_request';
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Latest saved draft */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FormDraftResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
    };
  };
  saveFormDraft: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Recoverable form. Slice A1 supports support_request, which needs support:request_create. */
        form_key: 'support_request';
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['FormDraftSave'];
      };
    };
    responses: {
      /** @description Saved draft with its new version */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FormDraftResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description CONFLICT when version does not match the stored draft; error.current_version gives the stored version, or null when none exists. DRAFT_DISCARDED when the draft was discarded within its lifetime and version is not that discard's; error.current_version is null, error.discarded_version is the version that starts a new draft and error.discarded_by_create names the create that wrote the tombstone (null after a DELETE). */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FormDraftConflict'];
        };
      };
      413: components['responses']['Error'];
      500: components['responses']['Error'];
    };
  };
  discardFormDraft: {
    parameters: {
      query?: {
        /** @description Version of the draft being discarded (decimal, no leading zeros). Omit when no unexpired draft is known. */
        version?: string;
      };
      header?: never;
      path: {
        /** @description Recoverable form. Slice A1 supports support_request, which needs support:request_create. */
        form_key: 'support_request';
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description No draft remains */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description CONFLICT when an unexpired draft of another version exists (saved by another tab or session after the one being discarded); error.current_version gives its version. Nothing is written. */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FormDraftConflict'];
        };
      };
      500: components['responses']['Error'];
    };
  };
  listSavedListViews: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description List that supports saved views. Any other key returns 404 RESOURCE_NOT_FOUND. */
        list_key: components['parameters']['SavedViewListKey'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The caller's views */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SavedListViewListResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createSavedListView: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description List that supports saved views. Any other key returns 404 RESOURCE_NOT_FOUND. */
        list_key: components['parameters']['SavedViewListKey'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SavedListViewCreate'];
      };
    };
    responses: {
      /** @description Saved view */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SavedListViewResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  applySavedListView: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description List that supports saved views. Any other key returns 404 RESOURCE_NOT_FOUND. */
        list_key: components['parameters']['SavedViewListKey'];
        /** @description A view of another user or shop, a malformed id and an unknown id all return 404 RESOURCE_NOT_FOUND. */
        view_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The view, re-validated */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SavedListViewApplyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  deleteSavedListView: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description List that supports saved views. Any other key returns 404 RESOURCE_NOT_FOUND. */
        list_key: components['parameters']['SavedViewListKey'];
        /** @description A view of another user or shop, a malformed id and an unknown id all return 404 RESOURCE_NOT_FOUND. */
        view_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The view is deleted */
      204: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  receiveViettelPostStatus: {
    parameters: {
      query?: {
        key_version?: number;
      };
      header?: never;
      path: {
        account_id: string;
      };
      cookie?: never;
    };
    /** @description Uncompressed JSON up to 64 KiB. */
    requestBody: {
      content: {
        'application/json': components['schemas']['ViettelPostStatusNotification'];
      };
    };
    responses: {
      /** @description Authenticated observation recorded */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            data: {
              /** @enum {string} */
              status: 'ACCEPTED' | 'DUPLICATE';
            };
            meta: components['schemas']['Meta'];
          };
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      413: components['responses']['Error'];
      429: components['responses']['RateLimited'];
      503: components['responses']['Error'];
    };
  };
  receiveCarrierWebhook: {
    parameters: {
      query?: never;
      header: {
        /** @description Signing time in Unix seconds. */
        'X-ShipDe-Webhook-Timestamp': string;
        /** @description Versioned lowercase hex HMAC-SHA256 with the account's derived webhook secret (e.g. `v1=<hex>`, `v2=<hex>`). */
        'X-ShipDe-Webhook-Signature': string;
        /** @description Provider event id. Signed with the body when present. */
        'X-ShipDe-Webhook-Id'?: string;
      };
      path: {
        account_id: string;
      };
      cookie?: never;
    };
    /** @description Carrier payload, a JSON object of at most 64 KiB, uncompressed. */
    requestBody: {
      content: {
        'application/json': {
          [key: string]: unknown;
        };
      };
    };
    responses: {
      /** @description Redelivery of a stored event; nothing new is stored */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierWebhookReceiptResponse'];
        };
      };
      /** @description New delivery stored */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierWebhookReceiptResponse'];
        };
      };
      400: components['responses']['Error'];
      /** @description WEBHOOK_SIGNATURE_INVALID for a missing, malformed, wrong or expired signature, or an unknown or revoked account */
      401: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      429: components['responses']['RateLimited'];
      503: components['responses']['Error'];
    };
  };
  globalSearch: {
    parameters: {
      query: {
        /** @description Search keyword (minimum 2 characters) */
        q: string;
        /** @description Filter entity type */
        type?: 'ALL' | 'ORDER' | 'WAYBILL' | 'BATCH' | 'CASE' | 'TRANSACTION';
        /** @description Maximum number of results to return */
        limit?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Search results */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SearchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  getHealthLive: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Process event loop is alive */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['LivenessResponse'];
        };
      };
    };
  };
  getHealthReady: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description All required dependencies are healthy */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReadinessResponse'];
        };
      };
      /** @description One or more dependencies are unavailable */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReadinessResponse'];
        };
      };
    };
  };
  register: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RegisterRequest'];
      };
    };
    responses: {
      /** @description Registration accepted with generic instructions */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RegistrationResponse'];
        };
      };
      400: components['responses']['Error'];
      429: components['responses']['RateLimited'];
    };
  };
  verifyEmail: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['VerifyEmailRequest'];
      };
    };
    responses: {
      /** @description Email verified successfully */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['VerifyResponse'];
        };
      };
      400: components['responses']['Error'];
      410: components['responses']['Error'];
    };
  };
  verifyPhone: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['VerifyPhoneRequest'];
      };
    };
    responses: {
      /** @description Phone verified successfully */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['VerifyResponse'];
        };
      };
      400: components['responses']['Error'];
      410: components['responses']['Error'];
    };
  };
  resendVerification: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ResendVerificationRequest'];
      };
    };
    responses: {
      /** @description Verification token or OTP resent */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ResendVerificationResponse'];
        };
      };
      400: components['responses']['Error'];
      429: components['responses']['RateLimited'];
    };
  };
  login: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['LoginRequest'];
      };
    };
    responses: {
      /** @description Authenticated or MFA challenge */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuthResponse'];
        };
      };
      400: components['responses']['Error'];
      /** @description INVALID_CREDENTIALS */
      401: components['responses']['Error'];
      /** @description Account status gate or OTP login disabled */
      403: components['responses']['Error'];
      429: components['responses']['RateLimited'];
    };
  };
  requestLoginOtp: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['LoginOtpRequestRequest'];
      };
    };
    responses: {
      /** @description Generic OTP challenge (anti-enumeration) */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['LoginOtpChallengeResponse'];
        };
      };
      400: components['responses']['Error'];
      /** @description AUTH_OTP_LOGIN_DISABLED when OTP login is not enabled */
      403: components['responses']['Error'];
      429: components['responses']['RateLimited'];
    };
  };
  verifyLoginOtp: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['LoginOtpVerifyRequest'];
      };
    };
    responses: {
      /** @description Authenticated session */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuthResponse'];
        };
      };
      /** @description INVALID_OTP */
      400: components['responses']['Error'];
      /** @description Account status gate or OTP login disabled */
      403: components['responses']['Error'];
      /** @description OTP_ALREADY_CONSUMED or OTP_EXPIRED */
      410: components['responses']['Error'];
      /** @description OTP_MAX_ATTEMPTS_EXCEEDED or RATE_LIMITED */
      429: components['responses']['RateLimited'];
    };
  };
  getMfaStatus: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current MFA status */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MfaStatusResponse'];
        };
      };
      401: components['responses']['Error'];
    };
  };
  startMfaSetup: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['MfaSetupRequest'];
      };
    };
    responses: {
      /** @description Provisioning URI and manual secret key */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MfaSetupResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      /** @description MFA already active */
      409: components['responses']['Error'];
    };
  };
  verifyMfaSetup: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['MfaSetupVerifyRequest'];
      };
    };
    responses: {
      /** @description Factor activated, returns 10 recovery codes and authenticated session */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MfaSetupVerifyResponse'];
        };
      };
      400: components['responses']['Error'];
      /** @description Activation conflict */
      409: components['responses']['Error'];
      /** @description Setup expired */
      410: components['responses']['Error'];
    };
  };
  verifyMfaChallenge: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['MfaChallengeVerifyRequest'];
      };
    };
    responses: {
      /** @description Session issued with auth_assurance=MFA */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuthResponse'];
        };
      };
      /** @description Invalid TOTP code */
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      /** @description Challenge expired or consumed */
      410: components['responses']['Error'];
      /** @description Rate limited (challenge or IP threshold) */
      429: components['responses']['RateLimited'];
    };
  };
  verifyMfaRecovery: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['MfaRecoveryVerifyRequest'];
      };
    };
    responses: {
      /** @description Code consumed and session issued */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MfaRecoveryVerifyResponse'];
        };
      };
      /** @description Invalid or already consumed recovery code */
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      /** @description Challenge expired or consumed */
      410: components['responses']['Error'];
      429: components['responses']['RateLimited'];
    };
  };
  regenerateMfaRecoveryCodes: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['MfaRegenerateRecoveryCodesRequest'];
      };
    };
    responses: {
      /** @description 10 new one-time recovery codes displayed once */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MfaRegenerateRecoveryCodesResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
    };
  };
  adminResetUserMfa: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        user_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['MfaAdminResetRequest'];
      };
    };
    responses: {
      /** @description Factor reset and sessions revoked */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MfaAdminResetResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description Idempotency conflict */
      409: components['responses']['Error'];
    };
  };
  listPermissions: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description List of all canonical platform capability permissions grouped by category */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PermissionsResponse'];
        };
      };
      401: components['responses']['Error'];
    };
  };
  listRoles: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description List of system roles and merchant-scoped custom roles */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RolesResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  createRole: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CreateRoleRequest'];
      };
    };
    responses: {
      /** @description Role created successfully */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RoleDetailResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  getRoleById: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Role detail including capability permissions and assigned user count */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RoleDetailResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  deleteRole: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Role deleted successfully */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DeleteRoleResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  updateRole: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UpdateRoleRequest'];
      };
    };
    responses: {
      /** @description Role updated successfully */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RoleDetailResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  listUsers: {
    parameters: {
      query?: {
        page?: number;
        limit?: number;
        /** @description Sort field, prefixed with - for descending order. */
        sort?: 'full_name' | '-full_name' | 'email' | '-email' | 'created_at' | '-created_at';
        role?: 'OWNER' | 'OPS_CSKH' | 'WAREHOUSE' | 'ACCOUNTANT';
        status?: 'ACTIVE' | 'SUSPENDED' | 'DISABLED' | 'PENDING_VERIFICATION' | 'INVITED';
        /** @description Case-insensitive match on full name, email or phone. The value must be at most 100 Unicode code points after trimming leading and trailing whitespace (longer gives 400 VALIDATION_ERROR); blank is ignored. */
        search?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of tenant users */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ListUsersResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getUser: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description User profile and scopes */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UserDetailResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  updateUser: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UpdateUserRequest'];
      };
    };
    responses: {
      /** @description Updated user profile */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UserDetailResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  getUserScopes: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description User scope assignments */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UserScopesResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  updateUserScopes: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UpdateUserScopesRequest'];
      };
    };
    responses: {
      /** @description Updated user scope assignments */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UserScopesResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  suspendUser: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SuspendUserRequest'];
      };
    };
    responses: {
      /** @description User suspended and sessions revoked */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SuspendUserResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
    };
  };
  activateUser: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['ActivateUserRequest'];
      };
    };
    responses: {
      /** @description User reinstated to active status */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ActivateUserResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
    };
  };
  deactivateUser: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['DeactivateUserRequest'];
      };
    };
    responses: {
      /** @description User deactivated and sessions revoked */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DeactivateUserResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
    };
  };
  checkUserScope: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CheckScopeRequest'];
      };
    };
    responses: {
      /** @description Scope authorization successful */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CheckScopeResponse'];
        };
      };
      401: components['responses']['Error'];
      /** @description Scope access denied */
      403: components['responses']['Error'];
    };
  };
  listInvitations: {
    parameters: {
      query?: {
        status?: 'PENDING' | 'ACCEPTED' | 'EXPIRED' | 'CANCELLED' | 'ALL';
        page?: number;
        limit?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description List of invitations */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ListInvitationsResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  createInvitation: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SendInvitationRequest'];
      };
    };
    responses: {
      /** @description Invitation created and sent */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SendInvitationResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  resendInvitation: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Invitation resent and expiration extended */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ResendInvitationResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  cancelInvitation: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Invitation cancelled */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CancelInvitationResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  verifyInvitation: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          token: string;
        };
      };
    };
    responses: {
      /** @description Token is valid and unexpired */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['VerifyInvitationResponse'];
        };
      };
      /** @description Token not found, expired, cancelled, or already used */
      404: components['responses']['Error'];
    };
  };
  acceptInvitation: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['AcceptInvitationRequest'];
      };
    };
    responses: {
      /** @description Invitation accepted and account activated */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AcceptInvitationResponse'];
        };
      };
      /** @description Invalid password, expired token, or token already used */
      400: components['responses']['Error'];
      /** @description Token not found or cancelled */
      404: components['responses']['Error'];
    };
  };
  getMe: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current user profile, merchant metadata, and personal preferences */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['GetMeResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
    };
  };
  updateMe: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UpdateMeRequest'];
      };
    };
    responses: {
      /** @description Profile updated successfully */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UpdateMeResponse'];
        };
      };
      /** @description Validation error or invalid phone/timezone format */
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description Privilege escalation denied, warehouse scope unauthorized, REAUTH_REQUIRED or INVALID_CURRENT_PASSWORD */
      403: components['responses']['Error'];
      /** @description Phone number already exists */
      409: components['responses']['Error'];
      /** @description Too many wrong current passwords */
      429: components['responses']['Error'];
    };
  };
  requestMyPhoneVerification: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Code sent */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MyPhoneVerificationSentResponse'];
        };
      };
      /** @description PHONE_MISSING */
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description PHONE_ALREADY_VERIFIED */
      409: components['responses']['Error'];
      /** @description RATE_LIMITED */
      429: components['responses']['Error'];
      /** @description Verification provider could not send the code */
      503: components['responses']['Error'];
    };
  };
  verifyMyPhone: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['VerifyMyPhoneRequest'];
      };
    };
    responses: {
      /** @description Phone verified */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['VerifyMyPhoneResponse'];
        };
      };
      /** @description INVALID_INPUT, INVALID_OTP or PHONE_MISSING */
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description PHONE_ALREADY_VERIFIED or PHONE_CHANGED */
      409: components['responses']['Error'];
      /** @description OTP_EXPIRED or OTP_ALREADY_CONSUMED */
      410: components['responses']['Error'];
      /** @description RATE_LIMITED */
      429: components['responses']['Error'];
    };
  };
  getMyPreferences: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current user preferences */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['GetPreferencesResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
    };
  };
  updateMyPreferences: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UpdatePreferencesRequest'];
      };
    };
    responses: {
      /** @description Preferences updated successfully */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UpdatePreferencesResponse'];
        };
      };
      /** @description Validation error or critical notification cannot be disabled */
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description Warehouse scope unauthorized */
      403: components['responses']['Error'];
    };
  };
  listSessions: {
    parameters: {
      query?: {
        page?: components['parameters']['Page'];
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Paged list of sessions */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ListSessionsResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
    };
  };
  revokeSession: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        sessionId: components['parameters']['SessionId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Session revoked */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RevokeSessionResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description Not owner of session or cross-tenant */
      403: components['responses']['Error'];
      /** @description Session not found */
      404: components['responses']['Error'];
    };
  };
  heartbeatSession: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        sessionId: components['parameters']['SessionId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Heartbeat updated */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['HeartbeatSessionResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description Session not active or not owned by caller */
      403: components['responses']['Error'];
      /** @description Session not found */
      404: components['responses']['Error'];
    };
  };
  revokeAllSessions: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RevokeAllSessionsRequest'];
      };
    };
    responses: {
      /** @description All sessions revoked */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RevokeAllSessionsResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
    };
  };
  listShops: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized shops */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ListShopsResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  createShop: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShopInput'];
      };
    };
    responses: {
      /** @description Created */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      400: components['responses']['Error'];
    };
  };
  getShopProfile: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current shop profile */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopProfileResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  updateShopProfile: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UpdateShopProfileInput'];
      };
    };
    responses: {
      /** @description Updated shop profile */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopProfileResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  getShopById: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Shop profile */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopProfileResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  updateShopById: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UpdateShopProfileInput'];
      };
    };
    responses: {
      /** @description Updated shop profile */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopProfileResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  listBranches: {
    parameters: {
      query?: {
        /** @description Page number. Sending page or limit turns paging on. */
        page?: number;
        /** @description Rows per page when paging. */
        limit?: number;
        /** @description Sort field, prefixed with - for descending order. */
        sort?: 'name' | '-name' | 'code' | '-code' | 'created_at' | '-created_at';
        status?: 'ACTIVE' | 'INACTIVE';
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized branches, all or one page */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ListBranchesResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createBranch: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CreateBranchInput'];
      };
    };
    responses: {
      /** @description Created branch */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BranchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
    };
  };
  getBranchById: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Branch details */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BranchResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  deleteBranch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Deleted branch confirmation */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['DeleteBranchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  updateBranch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UpdateBranchInput'];
      };
    };
    responses: {
      /** @description Updated branch */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BranchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
    };
  };
  listBranchActivity: {
    parameters: {
      query?: {
        limit?: number;
        /** @description Exclusive continuation for the same merchant and branch, ordered by recorded time and ID descending. */
        cursor?: string;
      };
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Page of committed branch activity with the current request correlation in metadata. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BranchActivityResponse'];
        };
      };
      /** @description Invalid limit or continuation. Restart at the first page. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          /**
           * @example {
           *       "error": {
           *         "code": "VALIDATION_ERROR",
           *         "message": "Tham số phân trang không hợp lệ",
           *         "retryable": false
           *       },
           *       "meta": {
           *         "correlation_id": "read-request-123"
           *       }
           *     }
           */
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description Current grants or branch scope deny this read. */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          /**
           * @example {
           *       "error": {
           *         "code": "FORBIDDEN",
           *         "message": "Bạn không có quyền xem lịch sử chi nhánh",
           *         "retryable": false
           *       },
           *       "meta": {
           *         "correlation_id": "read-request-123"
           *       }
           *     }
           */
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Branch unavailable in the session merchant. */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          /**
           * @example {
           *       "error": {
           *         "code": "BRANCH_NOT_FOUND",
           *         "message": "Không tìm thấy thông tin chi nhánh",
           *         "retryable": false
           *       },
           *       "meta": {
           *         "correlation_id": "read-request-123"
           *       }
           *     }
           */
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      503: components['responses']['Error'];
    };
  };
  activateBranch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Activated branch */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BranchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  deactivateBranch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Deactivated branch */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BranchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  listWarehouses: {
    parameters: {
      query?: {
        /** @description Page number. Sending page or limit turns paging on. */
        page?: number;
        /** @description Rows per page when paging. */
        limit?: number;
        /** @description Sort field, prefixed with - for descending order. */
        sort?: 'name' | '-name' | 'code' | '-code' | 'created_at' | '-created_at';
        status?: 'active' | 'inactive';
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Authorized warehouses, all or one page */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ListWarehousesResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createWarehouse: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CreateWarehouseInput'];
      };
    };
    responses: {
      /** @description Warehouse created */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WarehouseResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getWarehouseById: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Warehouse details */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WarehouseResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  deactivateWarehouse: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Warehouse deactivated */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WarehouseResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  updateWarehouseById: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UpdateWarehouseInput'];
      };
    };
    responses: {
      /** @description Warehouse updated */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WarehouseResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  setDefaultWarehouse: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Warehouse set as default */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WarehouseResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  downloadImportTemplate: {
    parameters: {
      query?: {
        format?: 'csv';
      };
      header?: never;
      path: {
        templateType: 'branches' | 'warehouses';
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description CSV template with the canonical header row and sample rows */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'text/csv': string;
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  uploadImport: {
    parameters: {
      query?: never;
      header?: {
        'Idempotency-Key'?: string;
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UploadImportInput'];
      };
    };
    responses: {
      /** @description Existing import for the same checksum or idempotency key */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ImportDetailResponse'];
        };
      };
      /** @description New import revision accepted for validation */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ImportDetailResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      /** @description MALWARE_SCANNER_UNAVAILABLE; no import is staged without a scanner verdict */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  stageSourceOrderImport: {
    parameters: {
      query: {
        /** @description Original file name; only its final segment is kept, sanitized, and it must end in .csv. */
        file_name: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'text/csv': string;
      };
    };
    responses: {
      /** @description The same bytes were already staged by this shop; the stored revision, unchanged */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SourceOrderImportRevisionEnvelope'];
        };
      };
      /** @description A new STAGED or BLOCKED revision with every row stored */
      201: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SourceOrderImportRevisionEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      /** @description MALWARE_SCANNER_UNAVAILABLE or STORAGE_UNAVAILABLE; nothing is staged */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  profileSourceOrderImport: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'text/csv': string;
      };
    };
    responses: {
      /** @description Profile of the file; blocked is true when any row has an ERROR issue */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SourceOrderImportProfileEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listImports: {
    parameters: {
      query?: {
        template_type?: 'branches' | 'warehouses';
        status?: string;
        limit?: number;
        offset?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Imports for the authenticated tenant, newest first */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ListImportsResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  getImport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Import detail */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ImportDetailResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  promoteImport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Import promoted */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PromoteImportResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
    };
  };
  listImportRows: {
    parameters: {
      query?: {
        status?: 'VALID' | 'ERROR' | 'WARNING';
        page?: number;
        limit?: number;
      };
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Paginated row results */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ListImportRowsResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  exportImportIssues: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One CSV line per ERROR or WARNING issue */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'text/csv': string;
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  runBulkAction: {
    parameters: {
      query?: never;
      header?: {
        /** @description Used when the body has no idempotency_key. */
        'Idempotency-Key'?: string;
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['BulkActionRequest'];
      };
    };
    responses: {
      /** @description Per-item outcomes, including partial failure */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BulkActionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
    };
  };
  getAdminOverview: {
    parameters: {
      query: {
        from: string;
        to: string;
        group?: 'day' | 'week' | 'month';
        after?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Platform totals and a page of at most ten shops */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            data: components['schemas']['AdminOverview'];
            meta: components['schemas']['Meta'];
          };
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getShopEntitlement: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Effective carrier performance access */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopEntitlementResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  setShopEntitlement: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShopEntitlementCommand'];
      };
    };
    responses: {
      /** @description Effective carrier performance access */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopEntitlementResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listShopCapabilities: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Effective capabilities */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopCapabilityListResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  setShopCapability: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
        capability: components['schemas']['ShopCapabilityId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShopCapabilityCommand'];
      };
    };
    responses: {
      /** @description The capability after the change (or unchanged on replay) */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopCapabilityResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getShopLimits: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Limits and usage */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopLimitsResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  setShopLimits: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShopLimitsCommand'];
      };
    };
    responses: {
      /** @description Limits and usage after the change */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopLimitsResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getShopSecurity: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Shop security state */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopSecurityResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  setShopSecurity: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShopSecuritySettingsCommand'];
      };
    };
    responses: {
      /** @description Shop security state after the change */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopSecurityResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  revokeShopSessions: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShopSessionRevokeCommand'];
      };
    };
    responses: {
      /** @description Shop security state with the revoked session count */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopSecurityResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  resetShopUserMfa: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
        user_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShopChangeControl'];
      };
    };
    responses: {
      /** @description Shop security state with the reset outcome */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopSecurityResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listAdminShops: {
    parameters: {
      query?: {
        limit?: number;
        offset?: number;
        search?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description List of shops */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AdminListShopsResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  createAdminShop: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['AdminCreateShopInput'];
      };
    };
    responses: {
      /** @description Shop and owner created successfully */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AdminCreateShopResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  listCarrierCapabilities: {
    parameters: {
      query?: {
        /** @description Page number, at most 100000. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Effective capabilities for carrier accounts in scope */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierCapabilityListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listCarriers: {
    parameters: {
      query?: {
        /** @description Filter by active status. If omitted, returns all carriers. */
        is_active?: boolean;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Carrier catalog list response */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierListResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  getCarrierDetail: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Canonical carrier code (GHN, GHTK, VIETTEL_POST, JT) or boundary alias (VTP, JT_EXPRESS). Case-sensitive. */
        code: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Carrier detail response */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierDetailResponseEnvelope'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  listCanonicalStatuses: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Canonical statuses response */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CanonicalStatusListResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  listFeeComponents: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Fee components response */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FeeComponentListResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  listCompatibilityMappings: {
    parameters: {
      query?: {
        /** @description Mapping domain (CARRIER_ALIAS, STATUS, FEE) */
        domain?: 'CARRIER_ALIAS' | 'STATUS' | 'FEE';
        /** @description Carrier code filter (canonical code or legacy alias) */
        carrier_code?: string;
        /** @description Exact raw string key from provider */
        raw_key?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Compatibility mappings response */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CompatibilityMappingListResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  rotateCarrierCredential: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CarrierCredentialRotateInput'];
      };
    };
    responses: {
      /** @description Committed credential state of the account */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierCredentialLifecycleResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  revokeCarrierCredential: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Committed credential state of the account */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierCredentialLifecycleResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  revealCarrierWebhookSecret: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current derived webhook signing secret and active overlap metadata */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierWebhookSecretResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  rotateCarrierWebhookSecret: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['CarrierWebhookSecretRotateInput'];
      };
    };
    responses: {
      /** @description Newly active webhook signing secret and bounded overlap metadata */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierWebhookSecretResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listAdminCarrierCatalogRevisions: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Catalog revisions with row counts */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierCatalogRevisionListResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createAdminCarrierCatalogDraft: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CarrierCatalogDraftInput'];
      };
    };
    responses: {
      /** @description Draft created with the copied row counts */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierCatalogDraftResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  editAdminCarrierCatalogDraftRow: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        revision: string;
        kind: components['schemas']['CarrierCatalogRowKind'];
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CarrierCatalogRowValues'];
      };
    };
    responses: {
      /** @description The row after the change */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierCatalogRowResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  publishAdminCarrierCatalogDraft: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        revision: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': Record<string, never>;
      };
    };
    responses: {
      /** @description The committed publication, or its original result on replay */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierCatalogPublishResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  resolveCarrierAddressMapping: {
    parameters: {
      query: {
        carrier_code: components['schemas']['CarrierCode'];
        province_code: string;
        /** @description Omit for a ward directly under the province. */
        district_code?: string;
        ward_code?: string;
        /** @description RFC 3339 instant with seconds, at most millisecond precision and an explicit zone (Z or ±hh:mm); impossible calendar values such as 2026-02-30 are rejected. Defaults to the request time. */
        at?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description MAPPED or NOT_MAPPED; a valid request that finds no mapping is not an error. Never cached: no ETag is sent and a conditional request never yields 304. */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierAddressResolutionResponse'];
        };
      };
      /** @description VALIDATION_ERROR; fields carry REQUIRED, INVALID_TYPE, INVALID_FORMAT or UNKNOWN_FIELD (one query entry, no names). Submitted values are never echoed. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without a shop session or without order:view_create */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description INTERNAL_ERROR on an unexpected failure, without detail */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Retryable SERVICE_UNAVAILABLE while the permission catalog is initializing */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  listCarrierAccounts: {
    parameters: {
      query?: {
        /** @description Page number, at most 100000. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Carrier accounts in scope */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierAccountListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  connectCarrierAccount: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CarrierAccountInput'];
      };
    };
    responses: {
      202: components['responses']['CommandAccepted'];
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  setCarrierPermissionProfile: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CarrierPermissionProfileInput'];
      };
    };
    responses: {
      /** @description Committed carrier account permission profile */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            data: {
              /** Format: uuid */
              id: string;
              permission_profile: components['schemas']['CarrierPermissionProfile'];
            };
            meta: components['schemas']['Meta'];
          };
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  testCarrierAccount: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Connection test recorded (or replayed) */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierConnectionTestResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      429: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getCarrierAccountFallback: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Fallback plan of the account with the request correlation in metadata. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierFallbackResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description Unexpected failure. INTERNAL_ERROR without detail. */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          /**
           * @example {
           *       "error": {
           *         "code": "INTERNAL_ERROR",
           *         "message": "Đã có lỗi hệ thống, vui lòng thử lại sau",
           *         "retryable": true
           *       },
           *       "meta": {
           *         "correlation_id": "read-request-123"
           *       }
           *     }
           */
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Permissions are still initializing. SERVICE_UNAVAILABLE, retryable. */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  listRateContractDocuments: {
    parameters: {
      query?: {
        page?: number;
        page_size?: components['parameters']['PageSize'];
        carrier_account_id?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Contract documents in scope */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateContractDocumentListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  registerRateContractDocument: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RateContractDocumentInput'];
      };
    };
    responses: {
      /** @description Replay of an earlier registration with the same key and body */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateContractDocumentResponse'];
        };
      };
      /** @description Contract document registered as DRAFT */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateContractDocumentResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getRateContractDocument: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Contract document */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateContractDocumentResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listRawImports: {
    parameters: {
      query?: {
        source_type?: components['schemas']['RawSourceType'];
        limit?: number;
        offset?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Raw files in this tenant */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RawImportListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
    };
  };
  uploadRawImport: {
    parameters: {
      query: {
        source_type: components['schemas']['RawSourceType'];
        /** @description Original name; only the final path segment is kept, sanitized, ending .csv or .xlsx. */
        file_name: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/octet-stream': string;
      };
    };
    responses: {
      /** @description Duplicate of a held record */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RawImportUploadResponse'];
        };
      };
      /** @description Stored */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RawImportUploadResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getRawImport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Raw file metadata */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RawImportDetailResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  downloadRawImport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Attachment with the exact uploaded bytes; Content-Type is the stored one. */
      200: {
        headers: {
          /** @description RFC 6266 attachment with an ASCII fallback and the UTF-8 name (RFC 8187). */
          'Content-Disposition'?: string;
          'Content-Length'?: number;
          'Cache-Control'?: 'private, no-store';
          'X-Content-Type-Options'?: 'nosniff';
          /** @description RFC 9530 SHA-256 of the body. */
          'Repr-Digest'?: string;
          'X-Raw-Import-SHA256'?: string;
          [name: string]: unknown;
        };
        content: {
          'text/csv': string;
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': string;
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  supersedeRawImport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RawImportSupersedeInput'];
      };
    };
    responses: {
      /** @description The same link was already recorded (replay) */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RawImportSupersedeResponse'];
        };
      };
      /** @description Superseded */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RawImportSupersedeResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
    };
  };
  getRawImportLineage: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Lineage of the file */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RawImportLineageResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  listCarrierCircuits: {
    parameters: {
      query?: {
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Circuit state per carrier account in scope */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierCircuitListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  previewAddressNormalization: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['AddressNormalizeInput'];
      };
    };
    responses: {
      /** @description Candidates in canonical code order, at most 10 */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AddressNormalizeResponse'];
        };
      };
      /** @description VALIDATION_ERROR. Malformed or non-JSON bodies give field body/INVALID_JSON before authentication; otherwise fields carry REQUIRED, INVALID_TYPE, UNKNOWN_FIELD (one body entry, no names) or TOO_LONG. Submitted text is never echoed. */
      400: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN_PERMISSION_REQUIRED when the user lacks order:view_create */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description PAYLOAD_TOO_LARGE when the body exceeds 16 KiB */
      413: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Retryable SERVICE_UNAVAILABLE while the permission catalog is initializing */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  checkServiceability: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ServiceabilityInput'];
      };
    };
    responses: {
      /** @description One option per account and service */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ServiceabilityResponse'];
        };
      };
      /** @description VALIDATION_ERROR. Malformed or non-JSON bodies give field body/INVALID_JSON before authentication; otherwise fields carry REQUIRED, INVALID_TYPE, INVALID_FORMAT, OUT_OF_RANGE or UNKNOWN_FIELD (one entry per object, no names); NOT_FOUND for a code outside the address reference and INVALID for a district outside its province or a ward outside its district or province. Submitted values are never echoed. */
      400: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN when the user lacks shipment:quote_carrier or is a platform administrator */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description PAYLOAD_TOO_LARGE when the body exceeds 16 KiB */
      413: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Retryable SERVICE_UNAVAILABLE while the permission catalog initializes or data cannot be read */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  listOrders: {
    parameters: {
      query?: {
        /** @description Page number, at most 100000. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
        /** @description Exact, case-sensitive order code. */
        source_order_code?: string;
        /** @description Exact phone, at most 32 characters as sent; spaces, dots and dashes are then ignored and the 0 and +84 forms of one number both match. Requires pii:unmask (403 FORBIDDEN otherwise), since a match would confirm a masked number. */
        recipient_phone?: string;
        /** @description Case-insensitive part of the recipient name, 2 to 255 characters, without %, _ or backslash. */
        recipient_name?: string;
        /** @description First creation day (YYYY-MM-DD, years 0001 to 9999, Vietnam time UTC+07:00), inclusive. */
        created_from?: string;
        /** @description Last creation day (YYYY-MM-DD, years 0001 to 9999, Vietnam time UTC+07:00), inclusive; not before created_from. */
        created_to?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of source orders */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SourceOrderListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createOrder: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SourceOrderCreateInput'];
      };
    };
    responses: {
      /** @description Source order created or replayed */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SourceOrderEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description IDEMPOTENCY_CONFLICT for a reused key with another body; DUPLICATE_ORDER_CODE for a taken source_order_code */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  validateOrder: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['OrderValidationInput'];
      };
    };
    responses: {
      /** @description Validation result; valid is false when any blocking issue exists */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OrderValidationEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listOrderIngestions: {
    parameters: {
      query?: {
        /** @description Page number, at most 100000. */
        page?: number;
        /** @description Batches per page, at most 50. */
        page_size?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of stored batches, without their rows */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OrderIngestionBatchListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  ingestOrders: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['OrderIngestionInput'];
      };
    };
    responses: {
      /** @description Batch processed; every row has an outcome */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OrderIngestionEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  ingestOrderFile: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['OrderFileIngestionInput'];
      };
    };
    responses: {
      /** @description Batch processed; every row has an outcome */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OrderIngestionEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getOrderIngestion: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        batch_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The stored batch and its rows */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OrderIngestionBatchEnvelope'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getOrder: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Source order */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SourceOrderEnvelope'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  updateOrder: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SourceOrderUpdateInput'];
      };
    };
    responses: {
      /** @description Order saved at the next version */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SourceOrderEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description VERSION_CONFLICT (with current_version when it was read) for a stale version; ORDER_NOT_EDITABLE for an ingested or shipping order; DUPLICATE_ORDER_CODE for a taken source_order_code */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SourceOrderVersionConflictError'];
        };
      };
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getShippingOptions: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      202: components['responses']['CommandAccepted'];
    };
  };
  selectShippingOption: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: uuid */
          quote_id: string;
          override_reason?: string;
        };
      };
    };
    responses: {
      /** @description Routing decision persisted */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      409: components['responses']['Error'];
    };
  };
  getLiveQuotes: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['LiveQuoteRequest'];
      };
    };
    responses: {
      /** @description One result per eligible account, in account creation order */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['LiveQuoteResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      /** @description Errors raised before the controller runs (body reader, session and permission guards) keep their own status and code regardless of elapsed time; QUOTE_BUDGET_EXHAUSTED is only produced by the quote handler. SERVICE_UNAVAILABLE: the permission catalog is initializing, or a guard's permission read failed (at any elapsed time), or the eligibility transaction failed with a non-4xx error (database or driver error included) before its own timeout and the receipt deadline. QUOTE_BUDGET_EXHAUSTED (retryable): the guards allowed the request and the body was valid but the budget, measured from receipt before the body is read, was spent (nothing left); or the eligibility transaction failed with a non-4xx error once its timeout or the receipt deadline had passed, or because it expired. No carrier is called in either case. */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  scanReturn: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ReturnScanInput'];
      };
    };
    responses: {
      /** @description Receipt recorded, or the receipt this scan key already recorded */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnScanReceiptEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description RETURN_ALREADY_RECEIVED (with receipt_id) when the parcel already has a receipt; RETURN_NOT_EXPECTED when the shipment is not returning; IDEMPOTENCY_CONFLICT for a reused key with another waybill */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnScanConflictError'];
        };
      };
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getReturnScanReceipt: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description The receipt id (return record) from scanReturn. */
        receipt_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The receipt */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnScanReceiptEnvelope'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getReturnCondition: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description The receipt id (return record) from scanReturn. */
        receipt_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The checklist with its revision and corrections */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnConditionRecordEnvelope'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  recordReturnCondition: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        /** @description The receipt id (return record) from scanReturn. */
        receipt_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ReturnConditionInput'];
      };
    };
    responses: {
      /** @description Checklist recorded, or the checklist this key already recorded */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnConditionChecklistEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description CONDITION_ALREADY_RECORDED (with check_id) when the receipt already has a checklist; IDEMPOTENCY_CONFLICT for a reused key with other answers */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnConditionConflictError'];
        };
      };
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  correctReturnCondition: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        /** @description The receipt id (return record) from scanReturn. */
        receipt_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ReturnConditionCorrectionInput'];
      };
    };
    responses: {
      /** @description Checklist corrected, or the current checklist for a replayed key */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnConditionRecordEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description CONDITION_REVISION_STALE (with check_id) when revision is not the current one; IDEMPOTENCY_CONFLICT for a reused key with another body */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnConditionConflictError'];
        };
      };
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  compareQuotes: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['LiveQuoteRequest'];
      };
    };
    responses: {
      /** @description The live-quote results plus the compared options */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['QuoteComparisonResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      /** @description As getLiveQuotes: SERVICE_UNAVAILABLE or QUOTE_BUDGET_EXHAUSTED, with no carrier called. */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  captureQuoteSnapshot: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['QuoteSnapshotCaptureRequest'];
      };
    };
    responses: {
      /** @description Replay of the snapshot already stored under this Idempotency-Key */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['QuoteSnapshotEnvelope'];
        };
      };
      /** @description Snapshot recorded */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['QuoteSnapshotEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      422: components['responses']['Error'];
      500: components['responses']['Error'];
      502: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getQuoteSnapshot: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The snapshot */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['QuoteSnapshotEnvelope'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
    };
  };
  decideRoute: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RoutingDecisionRequest'];
      };
    };
    responses: {
      /** @description The live-quote results plus the routing decision */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RoutingDecisionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description AUTO_ROUTING_DISABLED: no strategy was sent and the shop's routing policy is not enabled. No carrier is called. */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      /** @description As getLiveQuotes: SERVICE_UNAVAILABLE or QUOTE_BUDGET_EXHAUSTED, with no carrier called. */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  listShipmentDraftsForOrder: {
    parameters: {
      query: {
        source_order_id: string;
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of the order's drafts, newest first */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createShipmentDraft: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentDraftCreateInput'];
      };
    };
    responses: {
      /** @description Draft created or replayed at its current version */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description IDEMPOTENCY_CONFLICT for a reused key with another body; SHIPMENT_DRAFT_EXISTS (with draft_id when known) when the order already has an open draft */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftExistsError'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  bulkCreateShipmentsFromDrafts: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentBulkCreateInput'];
      };
    };
    responses: {
      /** @description One outcome per row, in request order */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentBulkCreateEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description IDEMPOTENCY_CONFLICT for a reused key with other rows */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  startShipmentBulkCreateJob: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentBulkCreateJobInput'];
      };
    };
    responses: {
      /** @description The job, running or already finished */
      202: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentBulkCreateJobEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description IDEMPOTENCY_CONFLICT for a reused key with other rows or from another user */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getShipmentBulkCreateJob: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Job progress and the rows answered so far, in row order */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentBulkCreateJobEnvelope'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  getShipmentDraft: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Shipment draft */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  updateShipmentDraft: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentDraftUpdateInput'];
      };
    };
    responses: {
      /** @description Draft saved at the next version */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description VERSION_CONFLICT with current_version when the draft was saved since `version`; SHIPMENT_NOT_EDITABLE once the draft was sent to the carrier or discarded */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftVersionConflictError'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listPickupRequests: {
    parameters: {
      query: {
        pickup_date: string;
        warehouse_id?: string;
        status?: 'REQUESTED' | 'HANDED_OVER' | 'CANCELLED';
        limit?: number;
        /** @description next_cursor of the previous page; any other value is 400. */
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of pickup requests */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PickupRequestListEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createPickupRequest: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['PickupRequestCreateInput'];
      };
    };
    responses: {
      /** @description Pickup request recorded or replayed */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PickupRequestEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description IDEMPOTENCY_CONFLICT for a reused key with another body; PICKUP_NOT_ALLOWED with one field per shipment that is already requested or no longer awaits pickup; PICKUP_ALREADY_REQUESTED when a concurrent request took a shipment */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getPickupRequest: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Pickup request */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PickupRequestEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  cancelPickupRequest: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The cancelled pickup request */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PickupRequestEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description PICKUP_CANCEL_NOT_ALLOWED when the request was already handed over */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getPickupHandover: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Pickup handover */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PickupHandoverEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  recordPickupHandover: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['PickupHandoverCreateInput'];
      };
    };
    responses: {
      /** @description Handover recorded or replayed */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['PickupHandoverEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description IDEMPOTENCY_CONFLICT for a reused key with another body; HANDOVER_ALREADY_RECORDED when the request already has a handover; PICKUP_NOT_DUE before the pickup date; HANDOVER_NOT_ALLOWED with one NOT_IN_REQUEST field per listed shipment that is not an open shipment of the request */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  linkShipmentWaybill: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentWaybillLinkInput'];
      };
    };
    responses: {
      /** @description The same link was already recorded; it is returned unchanged */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentWaybillLinkEnvelope'];
        };
      };
      /** @description Waybill linked; the draft is CREATED and the shipment recorded */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentWaybillLinkEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description VERSION_CONFLICT (with current_version when it was read) for a stale version; SHIPMENT_NOT_EDITABLE when the draft is no longer a draft; SHIPMENT_ALREADY_LINKED when the draft has another link; WAYBILL_ALREADY_LINKED when the waybill belongs to another shipment of the shop */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftVersionConflictError'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listShipmentDraftVersions: {
    parameters: {
      query?: {
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of the draft's versions, newest first */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftVersionListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  discardShipmentDraft: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentDraftDiscardInput'];
      };
    };
    responses: {
      /** @description The draft, now DISCARDED */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description VERSION_CONFLICT with current_version when the draft was saved since `version`; SHIPMENT_NOT_EDITABLE once the draft was sent to the carrier */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftVersionConflictError'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createShipmentFromDraft: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentCreateInput'];
      };
    };
    responses: {
      /** @description The create command in its current state */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentCreateCommandEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description VERSION_CONFLICT (with current_version when it was read) for a stale version; IDEMPOTENCY_CONFLICT for a reused key with another body; SHIPMENT_CREATE_EXISTS when the draft already has a create command */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentDraftVersionConflictError'];
        };
      };
      413: components['responses']['Error'];
      /** @description CARRIER_UNSUPPORTED when no confirmed create capability exists for the account (partner confirmation required), CARRIER_UNAVAILABLE (retryable) when the carrier is temporarily unavailable, CARRIER_ADDRESS_NOT_MAPPED (FEAT-ADR-02 D10) when the order's confirmed recipient address has no identifier for the account's carrier: one field, recipient_address.province, .district or .ward with NOT_MAPPED, or recipient_address with NO_EFFECTIVE_VERSION or NOT_CONFIRMED (next_action CONFIRM_ADDRESS). Nothing was sent and the draft is unchanged. */
      422: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      503: components['responses']['Error'];
    };
  };
  settleShipmentCreate: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentCreateSettleInput'];
      };
    };
    responses: {
      /** @description The settled create command */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentCreateCommandEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description RECONCILIATION_NOT_REQUIRED when the draft has no command or the command does not wait for a person; VERSION_CONFLICT (with current_attempt) when the command is at another attempt */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  updateCreatedShipment: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentUpdateInput'];
      };
    };
    responses: {
      /** @description The update command in its current state */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentUpdateCommandEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description VERSION_CONFLICT (with current_version) for a stale version; IDEMPOTENCY_CONFLICT for a reused key with another body; SHIPMENT_NOT_UPDATABLE when the shipment is not CREATED or (A2) its parcel is past pickup; SHIPMENT_UPDATE_IN_PROGRESS while another update has no settled outcome; REQUOTE_REQUIRED (with price_affecting_fields) for an unconfirmed price-affecting change */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentUpdateConflictError'];
        };
      };
      413: components['responses']['Error'];
      /** @description CARRIER_UNSUPPORTED when no confirmed update capability exists for the account (partner confirmation required), CARRIER_UNAVAILABLE (retryable) when the carrier is temporarily unavailable. Nothing was sent or written. */
      422: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      503: components['responses']['Error'];
    };
  };
  getShipmentDraftRecovery: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Recovery plan for the draft */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentRecoveryEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createShipment: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: uuid */
          source_order_id: string;
          /** Format: uuid */
          routing_decision_id: string;
        };
      };
    };
    responses: {
      202: components['responses']['CommandAccepted'];
      409: components['responses']['Error'];
    };
  };
  getShipment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Shipment detail */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      404: components['responses']['Error'];
    };
  };
  cancelShipment: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentCancelInput'];
      };
    };
    responses: {
      /** @description The recorded cancel request, created or replayed */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentCancelResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getShipmentLabel: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The carrier label, else the approved normalized label */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentLabelResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  printShipmentLabels: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShipmentLabelPrintRequest'];
      };
    };
    responses: {
      /** @description Labels recorded as printed */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentLabelPrintResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  requestRedelivery: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      202: components['responses']['CommandAccepted'];
    };
  };
  getShipmentCarrierSwitch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Carrier switch plan for the shipment */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentCarrierSwitchEnvelope'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  requestExceptionRedelivery: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ExceptionRedeliveryInput'];
      };
    };
    responses: {
      /** @description Replay of the request this Idempotency-Key already recorded */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionRedeliveryResponse'];
        };
      };
      /** @description The new redelivery request */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionRedeliveryResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description IDEMPOTENCY_CONFLICT, REDELIVERY_NOT_APPLICABLE, CASE_CLOSED, REDELIVERY_ALREADY_OPEN (with request_id when a request is open), VERSION_CONFLICT (with current_version) or CASE_VERSION_EXHAUSTED */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionRedeliveryConflictError'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  tickExceptionRedeliveryChecklistStep: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
        /** @description The redelivery request id; malformed, foreign or another case's ids are 404. */
        request_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ExceptionRedeliveryStepInput'];
      };
    };
    responses: {
      /** @description The request with the step done (or the replayed state) */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionRedeliveryResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description CHECKLIST_NOT_APPLICABLE, STEP_ALREADY_DONE, CHECKLIST_CLOSED or VERSION_CONFLICT (with current_version) */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionRedeliveryConflictError'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  closeExceptionRedeliveryChecklist: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
        /** @description The redelivery request id; malformed, foreign or another case's ids are 404. */
        request_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ExceptionRedeliveryCloseInput'];
      };
    };
    responses: {
      /** @description The closed request (or the replayed state) */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionRedeliveryResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description CHECKLIST_NOT_APPLICABLE, VERSION_CONFLICT (with current_version), CHECKLIST_INCOMPLETE (with missing_steps), CASE_CLOSED or CASE_VERSION_EXHAUSTED */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionRedeliveryConflictError'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getTracking: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Canonical and raw-safe timeline */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentTrackingResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listShipmentFindings: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The waybill's findings (possibly none) */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentFindingsResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getRoleDashboard: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Today's counts inside the caller's scope */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RoleDashboardResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getShipmentExpectedFee: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Expected base freight, or the reasons it could not be calculated */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentExpectedFeeResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createShipmentAuditRun: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The run this Idempotency-Key already created */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuditRunResponse'];
        };
      };
      /** @description A new run */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuditRunResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description RESOURCE_NOT_FOUND (step 3) when the shipment id in this request is foreign, missing, out-of-scope or malformed, whatever the Idempotency-Key (absent, invalid or already used); the denial is audited */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description IDEMPOTENCY_CONFLICT (step 5) when the key was used for a different shipment; reached only after the shipment in this request resolved in scope (step 3) and the key is valid (step 4); AUDIT_RUN_CONFLICT (retryable) after losing a concurrent run twice */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getAuditRun: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The stored run */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuditRunResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getShipmentFeeDiscrepancies: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Per-line, per-component fee comparison */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FeeDiscrepancyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  matchWaybill: {
    parameters: {
      query: {
        carrier_account_id: string;
        /** @description 1-64 characters of letters, digits, '.', '_', '/' or '-', starting with a letter or digit, after trimming surrounding whitespace. The 64-character limit applies to the trimmed value, so the schema sets no maxLength on the submitted value. */
        waybill: string;
        /** @description FEAT-MAT-02. The shop's order code as the carrier reported it; 1-128 characters after trimming, no control character. Compared exactly (case kept). */
        source_order_id?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Match decision for the waybill */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WaybillMatchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getWaybillProcessingStatus: {
    parameters: {
      query: {
        carrier_account_id: string;
        /** @description 1-64 characters of letters, digits, '.', '_', '/' or '-', starting with a letter or digit, after trimming surrounding whitespace. The 64-character limit applies to the trimmed value, so the schema sets no maxLength on the submitted value. */
        waybill: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Processing status of the waybill */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WaybillProcessingStatusResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getClaimEvidence: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Evidence checklist with the stored sources per code and the policy verdict */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimEvidenceChecklistResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  assignExceptionCase: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ExceptionAssignmentInput'];
      };
    };
    responses: {
      /** @description The case after the assignment */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionAssignmentResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description CASE_CLOSED, or VERSION_CONFLICT with the case's current_version */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionAssignmentConflictError'];
        };
      };
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getExceptionOutcomes: {
    parameters: {
      query?: {
        /** @description Inclusive start, RFC 3339 date-time with offset. */
        from?: string;
        /** @description Exclusive end, RFC 3339 date-time with offset. */
        to?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Outcome metrics over the caller's scope */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionOutcomesResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  detectShipmentExceptions: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Detection outcome for the shipment */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionDetectionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listTrackingEvents: {
    parameters: {
      query?: {
        before?: string;
        limit?: number;
      };
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of the timeline */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentTrackingEventPageResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getTrackingByWaybill: {
    parameters: {
      query?: {
        carrier?: string;
      };
      header?: never;
      path: {
        waybill: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Canonical and raw-safe timeline */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShipmentTrackingResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getFindingCase: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The finding's case */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCaseResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  openFindingCase: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The finding already had this case */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCaseResponse'];
        };
      };
      /** @description Case opened */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCaseResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  transitionFindingCase: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['FindingCaseTransitionRequest'];
      };
    };
    responses: {
      /** @description The case in the decided state */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCaseResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  updateFindingCaseMoney: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['FindingCaseMoneyUpdate'];
      };
    };
    responses: {
      /** @description The case with its money levels */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCaseResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listFindingCaseRecoveries: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The case and its recovery installments */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCaseRecoveriesResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  recordFindingCaseRecovery: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['FindingCaseRecoveryRequest'];
      };
    };
    responses: {
      /** @description The installment was already recorded */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCaseRecoveriesResponse'];
        };
      };
      /** @description The installment was recorded */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCaseRecoveriesResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createRecipientTrackingLink: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Link issued */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RecipientTrackingLinkResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getRecipientTracking: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        token: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Recipient-safe tracking view */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RecipientTrackingResponse'];
        };
      };
      400: components['responses']['Error'];
      404: components['responses']['Error'];
      429: components['responses']['RateLimited'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createRecipientAction: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path: {
        token: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RecipientActionRequest'];
      };
    };
    responses: {
      /** @description Replay of the action recorded with this Idempotency-Key */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RecipientActionResponse'];
        };
      };
      /** @description Action recorded */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RecipientActionResponse'];
        };
      };
      400: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      422: components['responses']['Error'];
      429: components['responses']['RateLimited'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  recordBillableEvents: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The statement's billing state after the command */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BillableEventsRecordResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  resolveTrackingStatusMapping: {
    parameters: {
      query: {
        /** @description Canonical code or boundary alias VTP or JT_EXPRESS. */
        carrier_code: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT' | 'VTP' | 'JT_EXPRESS';
        /** @description Raw carrier status exactly as received, 1–100 code points, not blank, without control characters. Matched case-sensitively and never trimmed or normalized. */
        raw_status: string;
        /** @description RFC 3339 instant with seconds, at most millisecond precision and an explicit zone (Z or ±hh:mm); impossible calendar values such as 2026-02-30 are rejected. Defaults to the request time. */
        at?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description MAPPED or UNMAPPED; a valid request that finds no mapping is not an error. Never cached: no ETag is sent and a conditional request never yields 304. */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['TrackingStatusResolutionResponse'];
        };
      };
      /** @description VALIDATION_ERROR; fields carry REQUIRED, INVALID_TYPE, INVALID_FORMAT or UNKNOWN_FIELD (one query entry, no names), or body/NOT_ALLOWED before authentication when a request body is sent. Submitted values are never echoed. */
      400: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without a shop session or without shipment:track_exceptions */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Retryable SERVICE_UNAVAILABLE while the permission catalog is initializing or on any unexpected failure, without detail */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  publishTrackingStatusMappingVersion: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['TrackingStatusMappingVersionPublishRequest'];
      };
    };
    responses: {
      /** @description The stored version and its entries */
      201: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['TrackingStatusMappingVersionPublishResponse'];
        };
      };
      /** @description VALIDATION_ERROR; fields name a path (entries[3].canonical_status) and a code such as REQUIRED, INVALID_TYPE, INVALID_FORMAT, INVALID_LENGTH, UNKNOWN_FIELD, DUPLICATE, NOT_IN_TAXONOMY or IN_PAST. Submitted values are never echoed and nothing is stored. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN unless the user is an active PLATFORM_ADMIN without a shop */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description MAPPING_VERSION_CONFLICT; nothing is stored */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      /** @description Retryable SERVICE_UNAVAILABLE on any unexpected failure, without detail */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  listTrackingUnmappedStatuses: {
    parameters: {
      query?: {
        /** @description Canonical code or boundary alias VTP or JT_EXPRESS; omitted lists every carrier. */
        carrier_code?: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT' | 'VTP' | 'JT_EXPRESS';
        page?: number;
        page_size?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of the queue with today's reading of every row */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['TrackingUnmappedStatusListResponse'];
        };
      };
      /** @description VALIDATION_ERROR; fields carry INVALID_TYPE (repeated), INVALID_FORMAT or UNKNOWN_FIELD (one query entry, no names), or body/NOT_ALLOWED before authentication when a request body is sent. Submitted values are never echoed. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN unless the user is an active PLATFORM_ADMIN without a shop */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Retryable SERVICE_UNAVAILABLE on any unexpected failure, without detail */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  getUsageStatement: {
    parameters: {
      query: {
        period: string;
        page?: number;
        page_size?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The usage statement of the period */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['UsageStatementResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listExpectedReturns: {
    parameters: {
      query?: {
        /** @description Page number, at most 100000. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of the expected-returns queue in the caller's scope */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExpectedReturnListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  adjustBillableEvent: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['BillingAdjustmentRequest'];
      };
    };
    responses: {
      /** @description Replay of the adjustment already made with this key */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BillingAdjustmentResponse'];
        };
      };
      /** @description The adjustment was made */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BillingAdjustmentResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getCarrierPerformance: {
    parameters: {
      query?: {
        /** @description First Vietnam (UTC+7) creation date, inclusive; 1970-01-01 or later. */
        from?: string;
        /** @description Last Vietnam (UTC+7) creation date, inclusive; 1970-01-01 or later. */
        to?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Per-carrier performance inside the caller's scope */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierPerformanceResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listSettlementPolicies: {
    parameters: {
      query?: {
        carrier_account_id?: string;
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Settlement policy versions in the session shop */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementPolicyListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createSettlementPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SettlementPolicyInput'];
      };
    };
    responses: {
      /** @description Draft version created */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getSettlementPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Settlement policy version */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  submitSettlementPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['SettlementPolicyEmptyActionInput'];
      };
    };
    responses: {
      /** @description Version submitted for review */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  approveSettlementPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['SettlementPolicyEmptyActionInput'];
      };
    };
    responses: {
      /** @description Version approved */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  rejectSettlementPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SettlementPolicyRejectInput'];
      };
    };
    responses: {
      /** @description Version rejected */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listMissingStatements: {
    parameters: {
      query?: {
        carrier_account_id?: string;
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Delivered waybills without a statement line in the session shop */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MissingStatementListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listMissingStatementHistory: {
    parameters: {
      query?: {
        /** @description Exclusive sequence cursor returned by the preceding page. */
        before_sequence?: number;
      };
      header?: never;
      path: {
        shipment_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Missing-statement history page for the waybill */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['MissingStatementHistoryResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listAuditPeriods: {
    parameters: {
      query?: {
        carrier_account_id?: string;
        /** @description Page number, 1-based. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Settlement periods in the session shop */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementPeriodListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createAuditPeriod: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['AuditPeriodInput'];
      };
    };
    responses: {
      /** @description Period opened */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementPeriodResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listSettlementBatches: {
    parameters: {
      query?: {
        /** @description Page number, 1-based. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path: {
        /** @description Settlement period id; a malformed, foreign or ungranted id is 404. */
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Settlement batches of the period with the period's control totals */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementBatchListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createSettlementBatch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Settlement period id; a malformed or foreign id is 404. */
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SettlementBatchInput'];
      };
    };
    responses: {
      /** @description Batch registered */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementBatchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  reportSettlementBatchTransfer: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Settlement period id; a malformed or foreign id is 404. */
        id: string;
        /** @description Settlement batch id in that period; a malformed or foreign id is 404. */
        batchId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SettlementBatchTransferInput'];
      };
    };
    responses: {
      /** @description Carrier transfer recorded */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementBatchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  recordSettlementBatchBankMatch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Settlement period id; a malformed or foreign id is 404. */
        id: string;
        /** @description Settlement batch id in that period; a malformed or foreign id is 404. */
        batchId: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SettlementBatchBankMatchInput'];
      };
    };
    responses: {
      /** @description Bank match recorded */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementBatchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listSettlementBatchWaybills: {
    parameters: {
      query?: {
        /** @description Page number, 1-based. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path: {
        /** @description Settlement period id; a malformed or foreign id is 404. */
        id: string;
        /** @description Settlement batch id in that period; a malformed or foreign id is 404. */
        batchId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Member waybills of the batch with whole-batch line totals */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementBatchWaybillListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getSettlementLineDrillDown: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Settlement period id; a malformed or foreign id is 404. */
        id: string;
        /** @description Settlement batch id in that period; a malformed or foreign id is 404. */
        batchId: string;
        /** @description Settlement line id in that batch; a malformed or foreign id is 404. */
        lineId: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The line with its rule, source row and file evidence */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementLineDrillDownResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  closeAuditPeriod: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': Record<string, never>;
      };
    };
    responses: {
      /** @description Period closed, or the stored answer to the same command */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementPeriodResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  reopenAuditPeriod: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['AuditPeriodReopenInput'];
      };
    };
    responses: {
      /** @description Period reopened, or the stored answer to the same command */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementPeriodResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  runAudit: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      202: components['responses']['CommandAccepted'];
    };
  };
  listBankMatchSuggestions: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Suggestions to confirm for the import's eligible inbound transactions */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankMatchSuggestionListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  decideBankMatchSuggestion: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['BankMatchSuggestionDecisionRequest'];
      };
    };
    responses: {
      /** @description The decision recorded now, or the stored decision of the same request */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankMatchSuggestionDecisionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listBankStatementImports: {
    parameters: {
      query?: {
        limit?: number;
        /** @description next_cursor of the previous page of the same listing; any other value is 400 INVALID_CURSOR. */
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of imports */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankStatementImportListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  importBankStatement: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['BankStatementImportInput'];
      };
    };
    responses: {
      /** @description The same file was already imported by this shop */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankStatementImportResponse'];
        };
      };
      /** @description Statement validated and staged (STAGED or BLOCKED) */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankStatementImportResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getBankStatementImport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The import */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankStatementImportResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listBankStatementImportLines: {
    parameters: {
      query?: {
        status?: 'VALID' | 'WARNING' | 'ERROR';
        direction?: 'CREDIT' | 'DEBIT';
        issue_code?: string;
        limit?: number;
        /** @description next_cursor of the previous page of the same listing; any other value is 400 INVALID_CURSOR. */
        cursor?: string;
      };
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of lines */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankStatementLineListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  runBankExactMatch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Outcome of every eligible line; new links stored */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankExactMatchRunResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listFindingCasePeriods: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The case's periods */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCasePeriodsResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  carryFindingCaseForward: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
        period: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The case was already carried into this period */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCasePeriodsResponse'];
        };
      };
      /** @description The case was carried into this period */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['FindingCasePeriodsResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listBankReferenceMatches: {
    parameters: {
      query?: {
        import_id?: string;
        carrier_account_id?: string;
        batch_ref?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The selected import's or batch's links inside the caller's scope */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankReferenceMatchListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  unlinkBankReferenceMatch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['BankReferenceUnlinkRequest'];
      };
    };
    responses: {
      /** @description Unlinked now, or the stored unlink of the same request */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankReferenceUnlinkResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description MATCH_UNLINKED, or CONFLICT (retryable) when a concurrent write won. */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  promoteBankStatementImport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The import was already promoted; the stored promotion, nothing written */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankStatementPromotionResponse'];
        };
      };
      /** @description Import promoted into bank transactions */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankStatementPromotionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listBankAllocations: {
    parameters: {
      query?: {
        bank_line_id?: string;
        carrier_account_id?: string;
        batch_ref?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The side's live links and totals */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankAllocationListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  allocateBankLine: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['BankLineAllocationInput'];
      };
    };
    responses: {
      /** @description The same link with the same amount already exists */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankAllocationResponse'];
        };
      };
      /** @description Allocation confirmed */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankAllocationResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description IMPORT_NOT_STAGED, LINE_NOT_ELIGIBLE, ALLOCATION_EXISTS, PERIOD_CLOSED (the batch reference has a promoted or manually registered settlement batch in a CLOSED period), LINE_OVER_ALLOCATED, BATCH_OVER_ALLOCATED, or CONFLICT (retryable) when a concurrent write won. */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  reverseBankAllocation: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['BankAllocationReversalInput'];
      };
    };
    responses: {
      /** @description Reversed now, or the stored reversal of the same request */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['BankAllocationReversalResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description ALLOCATION_REVERSED, PERIOD_CLOSED (the batch reference has a promoted or manually registered settlement batch in a CLOSED period), or CONFLICT (retryable) when a concurrent write won. */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  allocateBankTransaction: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['BankAllocationInput'];
      };
    };
    responses: {
      /** @description Allocation confirmed */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      409: components['responses']['Error'];
    };
  };
  transitionCase: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CaseTransitionInput'];
      };
    };
    responses: {
      /** @description Case transition recorded */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content?: never;
      };
      409: components['responses']['Error'];
    };
  };
  listRetentionPolicies: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One entry per data class */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RetentionPolicyListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  setRetentionPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RetentionPolicyInput'];
      };
    };
    responses: {
      /** @description The stored setting */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RetentionPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listCodLedger: {
    parameters: {
      query?: {
        /** @description Carrier filter: a canonical CarrierCode or a legacy alias (VTP for VIETTEL_POST, JT_EXPRESS for JT), normalized before filtering; matching is case-sensitive. */
        carrier_code?: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT' | 'VTP' | 'JT_EXPRESS';
        /** @description Page number, 1-based. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
        /** @description First Vietnam delivery date (UTC+7) of the period, inclusive. With from or to, only lines delivered inside the period are listed and summary is returned; from defaults to the 30 days ending on to. At most 92 days; from may not be after to or in the future. */
        from?: string;
        /** @description Last Vietnam delivery date of the period, inclusive; defaults to today in Vietnam. */
        to?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description COD ledger lines in the session shop */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CodLedgerListResponse'];
        };
      };
      /** @description VALIDATION_ERROR naming the field (carrier_code, page, page_size, from, to, or query for an unknown parameter); submitted values are never echoed. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without a shop session or without reconciliation:run_review_audit */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description INTERNAL_ERROR on an unexpected failure, without detail */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Retryable SERVICE_UNAVAILABLE while the permission catalog is initializing or a permission read fails */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  getAuditDashboard: {
    parameters: {
      query?: {
        /** @description Inclusive start Vietnam (UTC+7) calendar date (YYYY-MM-DD). Omit both from and to for an unfiltered A1 summary; when only to is sent, defaults to 30 days ending on to (clamped at 0000-01-01). */
        from?: string;
        /** @description Inclusive end Vietnam (UTC+7) calendar date (YYYY-MM-DD). Omit both from and to for an unfiltered A1 summary; when only from is sent, defaults to today in Vietnam. Window capped at 92 days. */
        to?: string;
        /** @description Optional carrier filter (canonical CarrierCode or aliases VTP, JT_EXPRESS). */
        carrier_code?: components['schemas']['CarrierCode'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Audit dashboard of the session shop */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuditDashboardResponse'];
        };
      };
      /** @description VALIDATION_ERROR naming the invalid field (from, to, carrier_code, or query for an unknown parameter); submitted names and values are never echoed. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without a shop session or without reconciliation:run_review_audit or reconciliation:view_audit */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description INTERNAL_ERROR without detail on an unexpected failure; non-retryable when a money sum exceeds the safe integer range. */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description SERVICE_UNAVAILABLE when a dependency fails */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  listAuditDashboardFindings: {
    parameters: {
      query?: {
        /** @description Inclusive start Vietnam (UTC+7) calendar date (YYYY-MM-DD) for finding created_at. */
        from?: string;
        /** @description Inclusive end Vietnam (UTC+7) calendar date (YYYY-MM-DD) for finding created_at. */
        to?: string;
        /** @description Optional carrier filter (canonical CarrierCode or aliases VTP, JT_EXPRESS). */
        carrier_code?: components['schemas']['CarrierCode'];
        /** @description Optional audit discrepancy type filter (D1–D7). */
        type?: components['schemas']['AuditDiscrepancyType'];
        /** @description Optional discrepancy status filter. */
        status?: components['schemas']['AuditFindingStatus'];
        /** @description 1-based page number (default 1, max 100000). */
        page?: number;
        /** @description Items per page (default 50, max 200). */
        page_size?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Scoped audit findings with statement, case and claim lineage */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuditDashboardFindingsResponse'];
        };
      };
      /** @description VALIDATION_ERROR naming the invalid field (from, to, carrier_code, type, status, page, page_size, or query for an unknown parameter); submitted values are never echoed. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without a shop session or without reconciliation:run_review_audit or reconciliation:view_audit */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description INTERNAL_ERROR without detail on an unexpected failure; non-retryable when a money figure is outside the safe integer range. */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description SERVICE_UNAVAILABLE when a dependency fails or snapshot serialization aborts */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  getAuditDashboardFinding: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Finding (discrepancy) UUID. */
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Single audit finding detail with lineage and sibling findings */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuditDashboardFindingDetailResponse'];
        };
      };
      /** @description VALIDATION_ERROR with field query for any query parameter; names and values are never echoed. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without a shop session or without reconciliation:run_review_audit or reconciliation:view_audit */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description RESOURCE_NOT_FOUND for unknown, foreign-tenant, out-of-scope, non-audit or malformed id */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description INTERNAL_ERROR without detail on an unexpected failure; non-retryable when a money figure is outside the safe integer range. */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description SERVICE_UNAVAILABLE when a dependency fails or snapshot serialization aborts */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  getReturnCustody: {
    parameters: {
      query?: {
        /** @description Page number, 1-based. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
        /** @description Paging anchor: only events with seq up to this value are paged (capped at this read's own event). Pass the meta.as_of_seq of the first page to keep later pages fixed. */
        as_of_seq?: number;
      };
      header?: never;
      path: {
        /** @description Return record id (UUID); any other value is RESOURCE_NOT_FOUND. */
        return_id: components['parameters']['ReturnId'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The custody history page */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnCustodyResponse'];
        };
      };
      /** @description VALIDATION_ERROR naming the field (page, page_size, as_of_seq, query for an unknown parameter, or body when a body is sent); submitted values are never echoed. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without a shop session or without a read permission */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description RESOURCE_NOT_FOUND for an unknown, malformed or out-of-scope return id */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description INTERNAL_ERROR on an unexpected failure, without detail */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Retryable SERVICE_UNAVAILABLE while the permission catalog is initializing or a permission read fails */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  recordReturnHandover: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': string;
      };
      path: {
        /** @description Return record id (UUID); any other value is RESOURCE_NOT_FOUND. */
        return_id: components['parameters']['ReturnId'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** Format: uuid */
          to_user_id: string;
        };
      };
    };
    responses: {
      /** @description Replay of the handover this Idempotency-Key already recorded */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnCustodyHandoverResponse'];
        };
      };
      /** @description The handover was recorded */
      201: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnCustodyHandoverResponse'];
        };
      };
      /** @description VALIDATION_ERROR naming the field (body, to_user_id, Idempotency-Key); to_user_id NOT_ELIGIBLE when the receiver cannot hold this return. Values are never echoed. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without a shop session or shipment:receive_return; SCOPE_FORBIDDEN when the caller may read but not write this return. */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description RESOURCE_NOT_FOUND for an unknown, malformed or out-of-scope return id */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description IDEMPOTENCY_CONFLICT (key reused for another request) or CUSTODY_SAME_HOLDER */
      409: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description PAYLOAD_TOO_LARGE when the body exceeds 1024 bytes (checked after authorization) */
      413: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description INTERNAL_ERROR on an unexpected failure, without detail */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Retryable SERVICE_UNAVAILABLE while the permission catalog is initializing or a permission read fails */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  getCodLedgerDrillDown: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Shipment id of a COD ledger line. A malformed, unknown, foreign, out-of-scope or non-ledger shipment gives the same 404. */
        shipment_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The ledger line with its rule and source rows */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CodDrillDownResponse'];
        };
      };
      /** @description VALIDATION_ERROR on field query when any query parameter is sent; never echoed. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without a shop session or without reconciliation:run_review_audit */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description NOT_FOUND when the shipment is not a COD ledger line visible to the session */
      404: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description INTERNAL_ERROR on an unexpected failure, without detail */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Retryable SERVICE_UNAVAILABLE while the permission catalog is initializing or a permission read fails */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  getCodDashboard: {
    parameters: {
      query?: {
        /** @description First Vietnam (UTC+7) delivery date, inclusive. Default 29 days before `to`. */
        from?: string;
        /** @description Last Vietnam (UTC+7) delivery date, inclusive. Default today; at most 92 days. */
        to?: string;
        /** @description Carrier filter: a canonical CarrierCode or a legacy alias (VTP for VIETTEL_POST, JT_EXPRESS for JT), normalized before filtering; matching is case-sensitive. */
        carrier_code?: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT' | 'VTP' | 'JT_EXPRESS';
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Batch/COD dashboard of the session shop */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CodDashboardResponse'];
        };
      };
      /** @description VALIDATION_ERROR naming the field (from, to, carrier_code, or query for an unknown parameter); submitted values are never echoed. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without a shop session or without reconciliation:run_review_audit */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description INTERNAL_ERROR on an unexpected failure, without detail */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Retryable SERVICE_UNAVAILABLE while the permission catalog is initializing or a permission read fails */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  listCarrierStatementImports: {
    parameters: {
      query: {
        carrier_account_id: string;
        limit?: number;
        /** @description next_cursor of the previous page of the same listing; any other value is 400 INVALID_CURSOR. */
        cursor?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of imports */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementImportListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  importCarrierStatement: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CarrierStatementImportInput'];
      };
    };
    responses: {
      /** @description The same file was already imported for this carrier account */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementImportResponse'];
        };
      };
      /** @description Statement validated and staged (STAGED or BLOCKED) */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementImportResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  checkCarrierStatementLateDelivery: {
    parameters: {
      query: {
        /** @description Reference transit time in whole hours (not a verified carrier policy). */
        reference_hours: number;
      };
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The check had already run for this reference; the stored results */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['LateDeliveryCheckResponse'];
        };
      };
      /** @description The check ran and its results were stored */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['LateDeliveryCheckResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listCarrierStatementCodFindings: {
    parameters: {
      query?: {
        outcome?: 'MATCHED' | 'COD_SHORT' | 'COD_OVER' | 'NO_SHIPMENT' | 'UNVERIFIABLE';
        limit?: number;
        /** @description next_cursor of the previous page of the same import and outcome filter; any other value is 400 INVALID_CURSOR. */
        cursor?: string;
      };
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of the stored COD results */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CodResultPageResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  checkCarrierStatementCod: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The check had already run; the stored results */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CodCheckResponse'];
        };
      };
      /** @description The check ran and its results were stored */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CodCheckResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getClaimTracking: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The claim's tracking timeline */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimTrackingResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  recordClaimTrackingEvent: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ClaimTrackingInput'];
      };
    };
    responses: {
      /** @description Step recorded, or the recorded step replayed */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimTrackingEventResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getCarrierStatementImport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The import */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementImportResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listCarrierStatementImportLines: {
    parameters: {
      query?: {
        status?: 'VALID' | 'WARNING' | 'ERROR';
        batch_ref?: string;
        issue_code?: string;
        limit?: number;
        /** @description next_cursor of the previous page of the same listing; any other value is 400 INVALID_CURSOR. */
        cursor?: string;
      };
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of lines */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementLineListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getCarrierStatementDuplicateDeductions: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Duplicate deduction findings of the import */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementDuplicateDeductionsResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  linkStatementLine: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        line_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CarrierStatementLineLinkInput'];
      };
    };
    responses: {
      /** @description The line is already linked to this shipment; the stored link is returned */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementLineMatchResponse'];
        };
      };
      /** @description Link created */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementLineMatchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  unlinkStatementLineMatch: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        match_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CarrierStatementLineUnlinkInput'];
      };
    };
    responses: {
      /** @description The match, now UNLINKED */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementLineMatchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listManualMatchQueue: {
    parameters: {
      query?: {
        state?: 'OPEN' | 'LINKED';
        limit?: number;
        /** @description next_cursor of the previous page of the same import and state; any other value is 400 INVALID_CURSOR. */
        cursor?: string;
      };
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of the queue */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ManualMatchQueueResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listStatementWaybillProcessingStatuses: {
    parameters: {
      query?: {
        limit?: number;
        /** @description next_cursor of the previous page of the same import and status filter; any other value is 400 INVALID_CURSOR. */
        cursor?: string;
        /** @description Include only complete waybill groups with this status, before pagination. */
        status?: 'MATCHED' | 'CARRIER_ONLY' | 'AMBIGUOUS' | 'DATA_INCOMPLETE';
      };
      header?: never;
      path: {
        import_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of waybill processing statuses */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['StatementWaybillProcessingStatusResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getCarrierStatementValidation: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Validation report */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementValidationResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listCarrierStatementValidationIssues: {
    parameters: {
      query?: {
        severity?: 'BLOCKING' | 'WARNING';
        /** @description A field the import validation reports issues on. */
        field?:
          | 'row_structure'
          | 'waybill'
          | 'source_order_id'
          | 'batch_ref'
          | 'reported_on'
          | 'cod_vnd'
          | 'fee_base_vnd'
          | 'fee_surcharge_vnd'
          | 'fee_cod_vnd'
          | 'fee_insurance_vnd'
          | 'fee_return_vnd'
          | 'fee_vat_vnd'
          | 'charged_weight_g'
          | 'batch_total_cod_vnd'
          | 'batch_total_fee_vnd';
        code?:
          | 'REQUIRED'
          | 'INVALID_FORMAT'
          | 'INVALID_DATE'
          | 'INVALID_AMOUNT'
          | 'INVALID_WEIGHT'
          | 'EXTRA_COLUMNS'
          | 'BATCH_TOTAL_INCONSISTENT'
          | 'DATA_INCOMPLETE'
          | 'DUPLICATE_WAYBILL';
        limit?: number;
        /** @description next_cursor of the previous page of the same listing (same import and filters); any other value is 400 INVALID_CURSOR. */
        cursor?: string;
      };
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of issue lines */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementValidationIssueListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  checkCarrierStatementWeight: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The check had already run; the stored results */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WeightCheckResponse'];
        };
      };
      /** @description The check ran and its results were stored */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['WeightCheckResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  promoteCarrierStatementImport: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CarrierStatementPromotionRequest'];
      };
    };
    responses: {
      /** @description The import was already promoted into this period; the stored result */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementPromotionResponse'];
        };
      };
      /** @description The import was promoted */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierStatementPromotionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listCarrierStatementWaybillMatches: {
    parameters: {
      query?: {
        limit?: number;
        /** @description next_cursor of the previous page of the same import; any other value is 400 INVALID_CURSOR. */
        cursor?: string;
      };
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of the stored per-line results */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['StatementWaybillMatchLineResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  matchCarrierStatementWaybills: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The match had already run; the stored result counts */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['StatementWaybillMatchResponse'];
        };
      };
      /** @description The match ran and one result per line was stored */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['StatementWaybillMatchResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listClaimPolicies: {
    parameters: {
      query?: {
        carrier_code?: components['schemas']['ClaimPolicyCarrier'];
        claim_category?: components['schemas']['ClaimPolicyCategory'];
        /** @description Page number, 1-based. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Claim policy versions in the session shop */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimPolicyListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createClaimPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ClaimPolicyInput'];
      };
    };
    responses: {
      /** @description Draft version created */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getEffectiveClaimPolicy: {
    parameters: {
      query: {
        carrier_code: components['schemas']['ClaimPolicyCarrier'];
        claim_category: components['schemas']['ClaimPolicyCategory'];
        /** @description Local calendar day (YYYY-MM-DD); defaults to today in Asia/Ho_Chi_Minh. */
        on?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The approved version in force on that day */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimPolicyEffectiveResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      422: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getClaimPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Claim policy version */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimPolicyResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getClaimDeadline: {
    parameters: {
      query: {
        /** @description Carrier code; the shared aliases (VTP, JT_EXPRESS) are accepted. */
        carrier_code: string;
        claim_category: components['schemas']['ClaimPolicyCategory'];
        trigger_event: components['schemas']['ClaimPolicyTrigger'];
        /** @description RFC 3339 date-time with an explicit offset (percent-encode a plus sign), not before 2000-01-01 local time and at most five minutes in the future. */
        trigger_occurred_at: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Deadline and the policy version it was computed from */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimDeadlineResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      422: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  recordClaimDeadline: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The deadline stored on the claim and whether it has passed */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimDeadlineRecordResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      422: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createRateVersion: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RateVersionInput'];
      };
    };
    responses: {
      /** @description Draft version created */
      201: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateVersionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getEffectiveRateVersion: {
    parameters: {
      query: {
        carrier_account_id: string;
        service_code: string;
        date?: string;
        at?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Coverage of the date by an approved version */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateEffectiveVersionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getRateVersion: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Rate version */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateVersionResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  submitRateVersion: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['RateVersionEmptyActionInput'];
      };
    };
    responses: {
      /** @description Rate version submitted for review */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateVersionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  approveRateVersion: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['RateVersionEmptyActionInput'];
      };
    };
    responses: {
      /** @description Rate version approved */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateVersionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  rejectRateVersion: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RateVersionRejectInput'];
      };
    };
    responses: {
      /** @description Rate version rejected */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateVersionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  simulateRateVersion: {
    parameters: {
      query: {
        zone: components['schemas']['RateZone'];
        actual_weight_g: number;
        /** @description With width_cm and height_cm, all three or none. */
        length_cm?: number;
        width_cm?: number;
        height_cm?: number;
      };
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Worked example */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateSimulationResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listRateTestExamples: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Test examples with their current results */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateTestExampleListResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createRateTestExample: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RateTestExampleInput'];
      };
    };
    responses: {
      /** @description Test example stored */
      201: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RateTestExampleResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listSettlementThresholds: {
    parameters: {
      query?: {
        carrier_account_id?: string;
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Threshold versions in the session shop */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementThresholdListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  createSettlementThreshold: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SettlementThresholdInput'];
      };
    };
    responses: {
      /** @description Draft version created */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementThresholdResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  approveSettlementThreshold: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['SettlementThresholdEmptyActionInput'];
      };
    };
    responses: {
      /** @description Version approved */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementThresholdResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getCurrentSettlementOpeningCarry: {
    parameters: {
      query: {
        carrier_account_id: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current opening carry */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementOpeningCarryDiscoveryResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
    };
  };
  draftSettlementOpeningCarry: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['SettlementOpeningCarryInput'];
      };
    };
    responses: {
      /** @description Opening carry drafted, with a fresh ID when replacing a draft */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementOpeningCarryResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getSettlementOpeningCarry: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Opening carry evidence for review */
      200: {
        headers: {
          'Cache-Control'?: 'private, no-store';
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementOpeningCarryDetailResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
    };
  };
  approveSettlementOpeningCarry: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['SettlementThresholdEmptyActionInput'];
      };
    };
    responses: {
      /** @description Opening carry approved */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementOpeningCarryResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      415: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getEffectiveSettlementThreshold: {
    parameters: {
      query: {
        carrier_account_id: string;
        on: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The effective version, or null */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['SettlementThresholdEffectiveResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getRecommendationWeights: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current recommendation weights of the session shop */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RecommendationWeightsResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  saveRecommendationWeights: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RecommendationWeightsInput'];
      };
    };
    responses: {
      /** @description New weight version saved */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RecommendationWeightsResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getRoutingPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current routing policy of the session shop */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RoutingPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  saveRoutingPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RoutingPolicyInput'];
      };
    };
    responses: {
      /** @description New routing policy version saved */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RoutingPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  submitClaimPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['ClaimPolicyEmptyActionInput'];
      };
    };
    responses: {
      /** @description Claim policy version submitted for review */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  approveClaimPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: {
      content: {
        'application/json': components['schemas']['ClaimPolicyEmptyActionInput'];
      };
    };
    responses: {
      /** @description Claim policy version approved */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  rejectClaimPolicy: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ClaimPolicyRejectInput'];
      };
    };
    responses: {
      /** @description Claim policy version rejected */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimPolicyResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  submitClaim: {
    parameters: {
      query?: never;
      header: {
        'Idempotency-Key': components['parameters']['IdempotencyKey'];
      };
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ClaimSubmitInput'];
      };
    };
    responses: {
      /** @description Claim submitted, or the recorded submission replayed */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ClaimSubmissionResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  lookupReturnForIssue: {
    parameters: {
      query: {
        waybill: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The return of this waybill */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnIssueLookupResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listReturnIssueCases: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        return_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The return's issue cases, possibly none */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnIssueCaseListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  openReturnIssueCase: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        return_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['OpenReturnIssueCaseRequest'];
      };
    };
    responses: {
      /** @description The stored case for this return and issue type. Its evidence ids are only those inside the replaying actor's warehouse and branch scope, so the list may be empty. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnIssueCaseReplayResponse'];
        };
      };
      /** @description Case and discrepancy opened */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnIssueCaseResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getReturnIssueCase: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        return_id: string;
        case_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The issue case */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnIssueCaseDetailResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  uploadAttachment: {
    parameters: {
      query?: never;
      header?: {
        /** @description Replaying the same request returns its stored attachment. Reusing the key for another request returns IDEMPOTENCY_CONFLICT. */
        'Idempotency-Key'?: string;
      };
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['UploadAttachmentRequest'];
      };
    };
    responses: {
      /** @description Attachment uploaded successfully */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttachmentSingleResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      409: components['responses']['Error'];
      /** @description INTERNAL_ERROR for an unexpected failure */
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listAttachments: {
    parameters: {
      query?: {
        entity_type?: 'RETURN';
        /** @description Return UUID or tracking code. Either form matches evidence uploaded with the other. */
        entity_id?: string;
        page?: number;
        page_size?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Newest first */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttachmentListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description INTERNAL_ERROR for an unexpected failure */
      500: components['responses']['Error'];
      /** @description SERVICE_UNAVAILABLE when permissions or roles cannot be loaded */
      503: components['responses']['Error'];
    };
  };
  getAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Attachment metadata */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttachmentSingleResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without return evidence permission, SCOPE_FORBIDDEN outside the actor's warehouse or branch scope */
      403: components['responses']['Error'];
      /** @description ATTACHMENT_NOT_FOUND, including rows of another merchant */
      404: components['responses']['Error'];
      /** @description INTERNAL_ERROR for an unexpected failure */
      500: components['responses']['Error'];
      /** @description SERVICE_UNAVAILABLE when permissions or roles cannot be loaded */
      503: components['responses']['Error'];
    };
  };
  deleteAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** @constant */
          confirm: true;
        };
      };
    };
    responses: {
      /** @description Object removed and deletion audited */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            /** @constant */
            success: true;
            data: {
              /** Format: uuid */
              id: string;
              /** @constant */
              status: 'DELETED';
            };
            meta: {
              correlation_id: string;
            };
          };
        };
      };
      /** @description CONFIRMATION_REQUIRED or VALIDATION_ERROR */
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without return evidence permission or SCOPE_FORBIDDEN outside a linked location */
      403: components['responses']['Error'];
      /** @description ATTACHMENT_NOT_FOUND for unknown, deleted, foreign or unowned return evidence */
      404: components['responses']['Error'];
      /** @description ATTACHMENT_DELETE_PENDING when a competing request or retention owns the claim */
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      /** @description STORAGE_UNAVAILABLE on object deletion failure or SERVICE_UNAVAILABLE */
      503: components['responses']['Error'];
    };
  };
  bulkDeleteAttachments: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** @constant */
          confirm: true;
          ids: string[];
        };
      };
    };
    responses: {
      /** @description Per-item deletion report in input order */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            /** @constant */
            success: true;
            data: {
              succeeded_ids: string[];
              failed_ids: string[];
              results: (
                | {
                    id: string;
                    /** @constant */
                    status: 'DELETED';
                  }
                | {
                    id: string;
                    /** @constant */
                    status: 'FAILED';
                    /** @enum {string} */
                    error_code:
                      | 'VALIDATION_ERROR'
                      | 'ATTACHMENT_NOT_FOUND'
                      | 'SCOPE_FORBIDDEN'
                      | 'FORBIDDEN'
                      | 'SESSION_INVALID'
                      | 'ATTACHMENT_DELETE_PENDING'
                      | 'STORAGE_UNAVAILABLE'
                      | 'SERVICE_UNAVAILABLE'
                      | 'INTERNAL_ERROR';
                    retryable: boolean;
                  }
              )[];
            };
            meta: {
              correlation_id: string;
            };
          };
        };
      };
      /** @description CONFIRMATION_REQUIRED or VALIDATION_ERROR */
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without return evidence permission or shop session */
      403: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      /** @description SERVICE_UNAVAILABLE when permissions or roles cannot be loaded */
      503: components['responses']['Error'];
    };
  };
  quarantineReturnAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** @constant */
          confirm: true;
        };
      };
    };
    responses: {
      /** @description Quarantined return attachment metadata */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttachmentSingleResponse'];
        };
      };
      /** @description CONFIRMATION_REQUIRED or VALIDATION_ERROR */
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      /** @description ATTACHMENT_DELETE_PENDING when a competing request or retention owns the claim */
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  downloadAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Attachment content */
      200: {
        headers: {
          /** @description attachment with an ASCII filename fallback and an RFC 5987 filename* */
          'Content-Disposition'?: string;
          'Content-Length'?: number;
          'X-Checksum-Sha256'?: string;
          'x-correlation-id'?: string;
          [name: string]: unknown;
        };
        content: {
          'image/png': string;
          'image/jpeg': string;
          'image/webp': string;
          'application/pdf': string;
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      /** @description ATTACHMENT_NOT_FOUND, including a row whose object is outside the merchant's storage prefix or the configured bucket */
      404: components['responses']['Error'];
      /** @description ATTACHMENT_NOT_CLEARED when the content scan does not allow release */
      409: components['responses']['Error'];
      /** @description ATTACHMENT_INTEGRITY_FAILED when stored bytes are missing or do not match the SHA-256, INTERNAL_ERROR for an unexpected failure */
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listClaimAttachments: {
    parameters: {
      query?: {
        page?: number;
        page_size?: number;
      };
      header?: never;
      path: {
        /** @description Canonical UUID of the claim parent in the current merchant and actor location scopes. */
        claim_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Newest first */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttachmentListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without claim:verify_submit or shop session, SCOPE_FORBIDDEN when the claim or its shipment is outside the actor's warehouse or branch scope */
      403: components['responses']['Error'];
      /** @description RESOURCE_NOT_FOUND for unknown or foreign-tenant claims */
      404: components['responses']['Error'];
      /** @description INTERNAL_ERROR for an unexpected failure */
      500: components['responses']['Error'];
      /** @description SERVICE_UNAVAILABLE when permissions or roles cannot be loaded */
      503: components['responses']['Error'];
    };
  };
  getClaimAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Canonical UUID of the claim parent in the current merchant and actor location scopes. */
        claim_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Claim attachment metadata */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttachmentSingleResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without claim:verify_submit or shop session, SCOPE_FORBIDDEN when the claim, shipment or stored attachment row is outside the actor's warehouse or branch scope */
      403: components['responses']['Error'];
      /** @description ATTACHMENT_NOT_FOUND for unknown, inactive, wrong-claim, wrong-entity or foreign-tenant rows */
      404: components['responses']['Error'];
      /** @description INTERNAL_ERROR for an unexpected failure */
      500: components['responses']['Error'];
      /** @description SERVICE_UNAVAILABLE when permissions or roles cannot be loaded */
      503: components['responses']['Error'];
    };
  };
  deleteClaimAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Canonical UUID of the claim parent in the current merchant and actor location scopes. */
        claim_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': {
          /** @constant */
          confirm: true;
        };
      };
    };
    responses: {
      /** @description Object removed and deletion audited */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            /** @constant */
            success: true;
            data: {
              /** Format: uuid */
              id: string;
              /** @constant */
              status: 'DELETED';
            };
            meta: {
              correlation_id: string;
            };
          };
        };
      };
      /** @description CONFIRMATION_REQUIRED or VALIDATION_ERROR */
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without claim:verify_submit or SCOPE_FORBIDDEN outside the claim, shipment or attachment location */
      403: components['responses']['Error'];
      /** @description ATTACHMENT_NOT_FOUND for unknown, deleted, wrong-claim, wrong-entity, foreign or unowned evidence */
      404: components['responses']['Error'];
      /** @description ATTACHMENT_DELETE_PENDING when a competing request or retention owns the claim */
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      /** @description STORAGE_UNAVAILABLE on object deletion failure or SERVICE_UNAVAILABLE */
      503: components['responses']['Error'];
    };
  };
  downloadClaimAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        /** @description Canonical UUID of the claim parent in the current merchant and actor location scopes. */
        claim_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Claim attachment content */
      200: {
        headers: {
          /** @description attachment with an ASCII filename fallback and an RFC 5987 filename* */
          'Content-Disposition'?: string;
          'Content-Length'?: number;
          'X-Checksum-Sha256'?: string;
          'x-correlation-id'?: string;
          [name: string]: unknown;
        };
        content: {
          'image/png': string;
          'image/jpeg': string;
          'image/webp': string;
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description FORBIDDEN without claim:verify_submit or shop session, SCOPE_FORBIDDEN when the claim, shipment or stored attachment row is outside the actor's warehouse or branch scope */
      403: components['responses']['Error'];
      /** @description ATTACHMENT_NOT_FOUND for unknown, inactive, wrong-claim, foreign-tenant or unowned storage rows */
      404: components['responses']['Error'];
      /** @description ATTACHMENT_NOT_CLEARED when the content scan does not allow release */
      409: components['responses']['Error'];
      /** @description ATTACHMENT_INTEGRITY_FAILED when stored bytes are missing or do not match the SHA-256, INTERNAL_ERROR for an unexpected failure */
      500: components['responses']['Error'];
      /** @description STORAGE_UNAVAILABLE on storage read failure or SERVICE_UNAVAILABLE */
      503: components['responses']['Error'];
    };
  };
  listStatementAttachments: {
    parameters: {
      query?: {
        page?: number;
        page_size?: number;
      };
      header?: never;
      path: {
        statement_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Newest first with a stable ID tie-break */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttachmentListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getStatementAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        statement_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current scoped attachment metadata */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttachmentSingleResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  downloadStatementAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        statement_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Original attachment bytes */
      200: {
        headers: {
          'Content-Disposition'?: string;
          'Content-Length'?: number;
          'X-Checksum-Sha256'?: string;
          'x-correlation-id'?: string;
          [name: string]: unknown;
        };
        content: {
          'image/png': string;
          'image/jpeg': string;
          'image/webp': string;
          'text/csv': string;
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': string;
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listFindingAttachments: {
    parameters: {
      query?: {
        page?: number;
        page_size?: number;
      };
      header?: never;
      path: {
        finding_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Newest first with a stable ID tie-break */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttachmentListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getFindingAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        finding_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Current scoped attachment metadata */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AttachmentSingleResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  downloadFindingAttachment: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        finding_id: string;
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Original attachment bytes */
      200: {
        headers: {
          'Content-Disposition'?: string;
          'Content-Length'?: number;
          'X-Checksum-Sha256'?: string;
          'x-correlation-id'?: string;
          [name: string]: unknown;
        };
        content: {
          'image/png': string;
          'image/jpeg': string;
          'image/webp': string;
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listReturnDirectEvidence: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        return_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The return's direct evidence, possibly none */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnDirectEvidenceListResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  captureReturnDirectEvidence: {
    parameters: {
      query?: never;
      header?: {
        /** @description Replaying the same request returns the stored evidence. Reusing the key for another request returns IDEMPOTENCY_CONFLICT. */
        'Idempotency-Key'?: string;
      };
      path: {
        return_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['CaptureReturnEvidenceRequest'];
      };
    };
    responses: {
      /** @description Evidence captured, or the stored evidence of a replayed key */
      201: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ReturnDirectEvidenceResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listCarrierHealth: {
    parameters: {
      query?: {
        /** @description Page number, at most 100000. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Connector health for carrier accounts in scope */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['CarrierHealthListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listExceptionWorkbox: {
    parameters: {
      query?: {
        /** @description Page number, at most 100000. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
        type?: components['schemas']['ExceptionType'];
        status?: components['schemas']['ExceptionCaseStatus'];
        /** @description The shipment's carrier. */
        carrier_code?: 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT';
        /** @description Lowercase id of a warehouse row; matches cases storing that id or the row's code (a code equal to another row's id does not match). */
        warehouse_id?: string;
        /** @description A user id, or UNASSIGNED for cases nobody owns. */
        assigned_to?: string | 'UNASSIGNED';
        due_state?: 'OVERDUE' | 'DUE_SOON' | 'ON_TRACK';
        /** @description Cases at least this many whole hours old (since created_at). */
        min_age_hours?: number;
        /** @description Cases at most this many whole hours old (since created_at). */
        max_age_hours?: number;
        /** @description Shipment COD at least this many VND. */
        cod_min?: number;
        /** @description Shipment COD at most this many VND. */
        cod_max?: number;
        /** @description At least this many failed delivery attempts. */
        min_attempts?: number;
        /** @description At most this many failed delivery attempts. */
        max_attempts?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of the exception workbox in the caller's scope */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ExceptionWorkboxResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listNotifications: {
    parameters: {
      query?: {
        cursor?: string;
        limit?: number;
        unread_only?: boolean;
        severity?: 'critical' | 'high' | 'medium';
        status?: 'ACTIVE' | 'RESOLVED';
        event_type?:
          | 'EVT-COM-09-01'
          | 'EVT-COM-09-02'
          | 'EVT-COM-09-03'
          | 'EVT-COM-09-04'
          | 'EVT-COM-09-05'
          | 'EVT-COM-09-06'
          | 'EVT-COM-09-07'
          | 'EVT-COM-09-08'
          | 'EVT-COM-09-09'
          | 'EVT-COM-09-10'
          | 'EVT-COM-09-11'
          | 'EVT-COM-09-12'
          | 'EVT-COM-09-13'
          | 'EVT-COM-09-14';
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Scoped notification center list */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['NotificationListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  getNotificationUnreadCount: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Scoped unread notification count */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['NotificationUnreadCountResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  markNotificationRead: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Notification marked read (idempotent) */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['NotificationReadResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
    };
  };
  markAllNotificationsRead: {
    parameters: {
      query?: never;
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description All scoped notifications marked read */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['NotificationReadAllResponse'];
        };
      };
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  listAdminNotificationDeliveries: {
    parameters: {
      query?: {
        state?: 'UNKNOWN' | 'DEAD_LETTER';
        channel?: 'email';
        cursor?: string;
        limit?: number;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Recoverable notification email deliveries */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['NotificationDeliveryListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
    };
  };
  redeliverNotificationDelivery: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        delivery_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['RedeliverNotificationDeliveryInput'];
      };
    };
    responses: {
      /** @description Delivery recovery resolution applied */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['RedeliverNotificationDeliveryResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['Error'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
    };
  };
  listAuditLogs: {
    parameters: {
      query?: {
        limit?: number;
        /** @description Exclusive continuation for the same merchant and filters, ordered by recorded time and ID descending. */
        cursor?: string;
        /** @description Exact recorded resource type, for example `branch`, `Role` or `auth/login`. */
        entity_type?: string;
        /** @description Exact recorded action, for example `BRANCH_DEACTIVATED` or `carrier.connect.accepted`. */
        action?: string;
        /** @description Inclusive lower bound on the recorded time. RFC 3339 date-time with a four-digit year (0000-9999), `Z` or a numeric offset up to ±23:59 and at most six fraction digits, for example `2026-12-01T00:00:00+07:00`. */
        from?: string;
        /** @description Exclusive upper bound on the recorded time, same format as `from`; must be later than `from`. */
        to?: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Page of committed audit events with the current request correlation in metadata. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuditLogListResponse'];
        };
      };
      /** @description Unknown parameter, invalid filter, limit, date-time (`INVALID_DATE_TIME`), an empty or reversed range (`INVALID_RANGE` on `to`) or continuation. Restart at the first page. */
      400: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          /**
           * @example {
           *       "error": {
           *         "code": "VALIDATION_ERROR",
           *         "message": "Tham số tra cứu nhật ký không hợp lệ",
           *         "retryable": false,
           *         "fields": [
           *           {
           *             "field": "cursor",
           *             "code": "INVALID_CURSOR",
           *             "message": "Giá trị không hợp lệ, vui lòng tải lại trang đầu"
           *           }
           *         ]
           *       },
           *       "meta": {
           *         "correlation_id": "123e4567-e89b-12d3-a456-426614174000"
           *       }
           *     }
           */
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      /** @description Missing audit:view, a narrower store scope, an inactive user or a user outside the session merchant. */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          /**
           * @example {
           *       "error": {
           *         "code": "FORBIDDEN",
           *         "message": "Bạn không có quyền xem nhật ký kiểm toán",
           *         "retryable": false
           *       },
           *       "meta": {
           *         "correlation_id": "123e4567-e89b-12d3-a456-426614174000"
           *       }
           *     }
           */
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description Unexpected read failure. Safe to retry. */
      500: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          /**
           * @example {
           *       "error": {
           *         "code": "INTERNAL_ERROR",
           *         "message": "Không thể tải nhật ký kiểm toán lúc này",
           *         "retryable": true
           *       },
           *       "meta": {
           *         "correlation_id": "123e4567-e89b-12d3-a456-426614174000"
           *       }
           *     }
           */
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      /** @description RBAC seed or permission store temporarily unavailable. Safe to retry. */
      503: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          /**
           * @example {
           *       "error": {
           *         "code": "SERVICE_UNAVAILABLE",
           *         "message": "Yêu cầu không được xử lý",
           *         "retryable": true
           *       },
           *       "meta": {
           *         "correlation_id": "123e4567-e89b-12d3-a456-426614174000"
           *       }
           *     }
           */
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
    };
  };
  getShopLifecycle: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Lifecycle state and history */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopLifecycleResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  setShopLifecycle: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['ShopLifecycleCommand'];
      };
    };
    responses: {
      /** @description The committed lifecycle state */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['ShopLifecycleResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  getAdminFinanceUsagePreview: {
    parameters: {
      query: {
        period: string;
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Recorded usage and price coverage for the Vietnam calendar month. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': {
            data: components['schemas']['AdminFinanceUsage'];
            meta: components['schemas']['Meta'];
          };
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listAdminOutboxEvents: {
    parameters: {
      query?: {
        status?: 'PENDING' | 'PROCESSING' | 'FAILED';
        /** @description Page number, at most 100000. */
        page?: number;
        page_size?: components['parameters']['PageSize'];
      };
      header?: never;
      path?: never;
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description One page of outbox events in the requested status */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OutboxEventListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  requeueAdminOutboxEvent: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['OutboxEventCommandRequest'];
      };
    };
    responses: {
      /** @description The event after the command */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OutboxEventCommandResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  discardAdminOutboxEvent: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        id: components['parameters']['Id'];
      };
      cookie?: never;
    };
    requestBody: {
      content: {
        'application/json': components['schemas']['OutboxEventCommandRequest'];
      };
    };
    responses: {
      /** @description The event after the command */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['OutboxEventCommandResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      413: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  reconcileShopTracking: {
    parameters: {
      query?: never;
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description The reconciliation run's outcome */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['TrackingReconciliationResponse'];
        };
      };
      401: components['responses']['SessionInvalid'];
      403: components['responses']['Error'];
      404: components['responses']['Error'];
      409: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
  listSupportAuditLogs: {
    parameters: {
      query?: {
        limit?: number;
        /** @description Exclusive continuation for the same shop and filters. */
        cursor?: string;
        /** @description Exact recorded resource type, as in listAuditLogs. */
        entity_type?: string;
        /** @description Exact recorded action, as in listAuditLogs. */
        action?: string;
        /** @description Inclusive lower bound on the recorded time, as in listAuditLogs. */
        from?: string;
        /** @description Exclusive upper bound on the recorded time, as in listAuditLogs. */
        to?: string;
      };
      header?: never;
      path: {
        merchant_id: string;
      };
      cookie?: never;
    };
    requestBody?: never;
    responses: {
      /** @description Page of the shop's committed audit events; the read itself is recorded in the shop's log. */
      200: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          'application/json': components['schemas']['AuditLogListResponse'];
        };
      };
      400: components['responses']['Error'];
      401: components['responses']['SessionInvalid'];
      /** @description Not an active platform operator (FORBIDDEN), or the shop has no active support access grant (SUPPORT_ACCESS_REQUIRED). */
      403: {
        headers: {
          [name: string]: unknown;
        };
        content: {
          /**
           * @example {
           *       "error": {
           *         "code": "SUPPORT_ACCESS_REQUIRED",
           *         "message": "Cửa hàng chưa cấp hoặc đã thu hồi quyền truy cập hỗ trợ",
           *         "retryable": false
           *       },
           *       "meta": {
           *         "correlation_id": "123e4567-e89b-12d3-a456-426614174000"
           *       }
           *     }
           */
          'application/json': components['schemas']['ErrorResponse'];
        };
      };
      500: components['responses']['Error'];
      503: components['responses']['Error'];
    };
  };
}
