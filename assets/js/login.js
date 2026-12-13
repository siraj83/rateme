const Locale = window.AppLocale;

document
    .getElementById('loginForm')
    .addEventListener('submit', async (e) => {

        e.preventDefault();

        const phone =
            document
                .getElementById('phone')
                .value
                .trim();

        const password =
            document
                .getElementById('password')
                .value;

        const btn =
            document.getElementById('loginBtn');

        const originalText =
            snapshotMarkup(btn);

        renderMarkup(btn, 'جاري التحقق...');

        btn.disabled = true;

        try {

            const response =
                await RateMeSession.request('guest', '/api/login', {
                    method: 'POST',

                    headers: {
                        'Content-Type':
                            'application/json'
                    },

                    body: JSON.stringify({
                        phone,
                        password
                    })
                });

            const data =
                await response.json();

            if (!response.ok || !data.success) {

                // لا نعرض رسالة السيرفر الإنجليزية
                // ولا نكشف هل الخطأ في الهاتف أو كلمة المرور
                if (response.status === 401) {

                    showToast(
                        Locale.LOGIN.INVALID_CREDENTIALS,
                        'error'
                    );

                } else {

                    showToast(
                        Locale.LOGIN.LOGIN_ERROR,
                        'error'
                    );
                }

                return;
            }

            window.location.href =
                '/dashboard';

        } catch (error) {

            console.error(
                'Login error:',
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