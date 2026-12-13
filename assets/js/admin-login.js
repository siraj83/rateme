const Locale = window.AppLocale;

document
    .getElementById('adminLoginForm')
    .addEventListener('submit', async (e) => {

        e.preventDefault();

        const username =
            document
                .getElementById('username')
                .value
                .trim();

        const password =
            document
                .getElementById('password')
                .value;

        const btn =
            document.getElementById(
                'adminLoginBtn'
            );

        const originalText =
            snapshotMarkup(btn);

        renderMarkup(btn, 'جاري التحقق...');

        btn.disabled = true;

        try {

            const res =
                await RateMeSession.request('guest',
                    '/api/admin/login',
                    {
                        method: 'POST',

                        headers: {
                            'Content-Type':
                                'application/json'
                        },

                        body: JSON.stringify({
                            username,
                            password
                        })
                    }
                );

            const data =
                await res.json();

            if (!res.ok || !data.success) {

                if (res.status === 401) {

                    showToast(
                        Locale.ADMIN_LOGIN
                            .INVALID_CREDENTIALS,
                        'error'
                    );

                } else {

                    showToast(
                        Locale.ADMIN_LOGIN
                            .LOGIN_ERROR,
                        'error'
                    );
                }

                return;
            }

            window.location.href =
                '/admin';

        } catch (error) {

            console.error(
                'Admin login error:',
                error
            );

            showToast(
                Locale.COMMON.NETWORK_ERROR,
                'error'
            );

        } finally {

            renderMarkup(btn, originalText);

            btn.disabled = false;
        }

    });
