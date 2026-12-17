(function initializeSubscriptionModule() {

    async function loadSubscriptionInfo() {
        const container =
            document.getElementById('subscriptionInfo');

        if (!container) {
            return;
        }

        try {

            const data = await apiRequest(
                '/api/subscription'
            );

            const sub = data.subscription;
            if (sub.status === 'pending') {
                updateBranchesVisibility({ canManageMultipleBranches: false, showBranchStats: false });
                renderMarkup(container, safeMarkup`
                    <div class="subscription-box">
                        <div><strong>📦 الباقة المختارة:</strong> ${sub.plan_name || '-'}</div>
                        <div><strong>⏳ حالة الاشتراك:</strong> بانتظار التفعيل</div>
                        <p>سيتم تفعيل الباقة بعد اعتماد الدفع من إدارة Rate Me.</p>
                    </div>
                `);
                return;
            }

            const productsLimit =
                sub.max_products === null
                    ? 'غير محدود'
                    : `${sub.products_count} / ${sub.max_products}`;

            const activeBranches = Number(
                sub.active_branches_count ??
                sub.branches_count ??
                0
            );

            const archivedBranches = Number(
                sub.archived_branches_count ?? 0
            );

            const maxBranchesValue =
                sub.max_branches === null ||
                    sub.max_branches === undefined
                    ? null
                    : Number(sub.max_branches);

            const maxBranchesLabel =
                maxBranchesValue === null
                    ? 'غير محدود'
                    : maxBranchesValue;

            const canManageMultipleBranches =
                maxBranchesValue === null ||
                maxBranchesValue > 1;

            const showBranchStats =
                canManageMultipleBranches ||
                activeBranches > 1 ||
                archivedBranches > 0;

            updateBranchesVisibility({
                canManageMultipleBranches,
                showBranchStats
            });

            const branchesRow =
                showBranchStats
                    ? safeMarkup`
                        <div class="subscription-detail-row">
                            <span class="subscription-detail-label">
                                <i class="fas fa-code-branch"></i>
                                الفروع النشطة:
                            </span>

                            <strong
                                class="subscription-detail-value"
                                dir="ltr"
                            >
                                ${activeBranches} / ${maxBranchesLabel}
                            </strong>
                        </div>

                        <div class="subscription-detail-row">
                            <span class="subscription-detail-label">
                                <i class="fas fa-box-archive"></i>
                                الفروع المؤرشفة:
                            </span>

                            <strong class="subscription-detail-value">
                                ${archivedBranches}
                            </strong>
                        </div>
                    `
                    : '';

            const expiry = sub.ends_at ? new Date(sub.ends_at) : null;
            const trialExpiry = sub.status === 'trial' && expiry && Number.isFinite(expiry.getTime())
                ? safeMarkup`<p>تاريخ الانتهاء: <time datetime="${expiry.toISOString()}">${new Intl.DateTimeFormat('ar-LY', {
                    dateStyle: 'long', timeZone: 'Africa/Tripoli'
                }).format(expiry)}</time> · الأيام المتبقية: ${Math.max(0, Math.ceil((expiry - Date.now()) / 86400000))}</p>`
                : '';

            renderMarkup(container, safeMarkup`
                <div class="subscription-box">

                    <div>
                        <strong>📦 الباقة:</strong>
                        ${sub.plan_name || '-'}
                    </div>

                    <div>
                        <strong>🍽 المنتجات:</strong>
                        ${productsLimit}
                    </div>

                    ${branchesRow}
                    ${trialExpiry}
                    ${sub.status === 'expired' ? safeMarkup`
                        <p class="subscription-expired-message">
                            انتهت صلاحية اشتراك مطعمك. يرجى التواصل مع إدارة Rate Me للتجديد.
                        </p>
                    ` : ''}

                    <div>
                        <strong>الحالة:</strong>

                        <span
                            class="subscription-status ${sub.status || ''}"
                        >
                            ${formatSubscriptionStatus(sub.status)}
                        </span>
                    </div>

                </div>
            `);

        } catch (error) {

            if (error?.status === 401) {
                throw error;
            }

            console.error(
                'Load subscription error:',
                error
            );

            renderMarkup(container, safeMarkup`
                <div class="error-message">
                    ${getMessage(
                'COMMON.LOAD_ERROR',
                'تعذر تحميل بيانات الاشتراك.'
            )}
                </div>
            `);
        }
    }


    function updateBranchesVisibility({
        canManageMultipleBranches,
        showBranchStats
    }) {
        const branchesNav =
            document.querySelector(
                '[data-section="branchesSection"]'
            );

        const branchesSection =
            document.getElementById(
                'branchesSection'
            );

        const branchStatsSection =
            document.getElementById(
                'branchStatsSection'
            );

        branchesNav?.classList.toggle(
            'hidden',
            !canManageMultipleBranches
        );

        branchesSection?.classList.toggle(
            'hidden',
            !canManageMultipleBranches
        );

        branchStatsSection?.classList.toggle(
            'hidden',
            !showBranchStats
        );
    }


    function formatSubscriptionStatus(status) {
        const statuses = {
            active: 'نشط',
            trial: 'تجريبي',
            paused: 'موقوف مؤقتًا',
            suspended: 'معلّق',
            expired: 'منتهي',
            cancelled: 'ملغي',
            pending: 'قيد التفعيل'
        };

        return statuses[status] ||
            status ||
            '-';
    }


    /*
     * نعرض الدوال التي تحتاجها بقية ملفات Dashboard.
     * هذا يحافظ على التوافق مع app.js الحالي.
     */
    window.loadSubscriptionInfo =
        loadSubscriptionInfo;

    window.updateBranchesVisibility =
        updateBranchesVisibility;

    window.formatSubscriptionStatus =
        formatSubscriptionStatus;


    window.RateMeApp =
        window.RateMeApp || {};

    window.RateMeApp.subscription = {
        load: loadSubscriptionInfo,
        updateBranchesVisibility,
        formatStatus: formatSubscriptionStatus
    };

})();