(function initializeRestaurantModule() {

    window.currentRestaurantSlug =
        window.currentRestaurantSlug || '';

    async function loadRestaurant() {
        try {

            const data = await apiRequest(
                '/api/restaurant/me'
            );

            const restaurant =
                data.restaurant;

            window.currentRestaurantSlug =
                restaurant.slug || '';

            if (window.RateMeApp?.state) {
                window.RateMeApp.state.currentRestaurantSlug =
                    restaurant.slug || '';
            }

            const nameInput =
                document.getElementById(
                    'restaurantName'
                );

            const descInput =
                document.getElementById(
                    'restaurantDesc'
                );

            const locationInput =
                document.getElementById(
                    'restaurantLocation'
                );

            const mapsInput =
                document.getElementById(
                    'restaurantGoogleMapsUrl'
                );

            const logoInput =
                document.getElementById(
                    'restaurantLogo'
                );

            const welcomeMessage =
                document.getElementById(
                    'welcomeMsg'
                );

            if (nameInput) {
                nameInput.value =
                    restaurant.name || '';
            }

            if (descInput) {
                descInput.value =
                    restaurant.description || '';
            }

            if (locationInput) {
                locationInput.value =
                    restaurant.address || '';
            }

            if (mapsInput) {
                mapsInput.value =
                    restaurant.google_maps_url || '';
            }

            if (logoInput) {
                logoInput.value =
                    restaurant.logo_url || '';
            }

            if (welcomeMessage) {
                welcomeMessage.innerText =
                    `مرحبًا بك، ${restaurant.name} 👋`;
            }

            updateRestaurantLogoPreview(
                restaurant.logo_url
            );

            if (
                typeof generateRestaurantQR ===
                'function'
            ) {
                generateRestaurantQR(
                    restaurant.slug
                );
            }

        } catch (error) {

            if (error?.status === 401) {
                throw error;
            }

            console.error(
                'Load restaurant error:',
                error
            );

            showToast(
                getMessage(
                    'RESTAURANT.LOAD_ERROR',
                    'تعذر تحميل بيانات المطعم.'
                ),
                'error'
            );
        }
    }


    function updateRestaurantLogoPreview(
        logoUrl
    ) {
        const logoPreview =
            document.getElementById(
                'restaurantLogoPreview'
            );

        if (!logoPreview) {
            return;
        }

        if (logoUrl) {
            logoPreview.src = safeWebUrl(logoUrl);
            logoPreview.style.display =
                'block';
        } else {
            logoPreview.src = '';
            logoPreview.style.display =
                'none';
        }
    }


    async function saveRestaurant() {
        const button =
            document.getElementById(
                'saveRestaurantBtn'
            );

        if (!button) {
            return;
        }

        const originalContent =
            snapshotMarkup(button);

        button.disabled = true;

        renderMarkup(button, safeMarkup`
            <i class="fas fa-spinner fa-spin"></i>
            جاري الحفظ...
        `);

        try {

            const uploadedLogoUrl =
                await uploadImage(
                    'restaurantLogoFile'
                );

            const name =
                document
                    .getElementById(
                        'restaurantName'
                    )
                    ?.value
                    .trim() || '';

            if (!name) {
                showToast(
                    getMessage(
                        'RESTAURANT.NAME_REQUIRED',
                        'اسم المطعم مطلوب.'
                    ),
                    'warning'
                );

                document
                    .getElementById(
                        'restaurantName'
                    )
                    ?.focus();

                return;
            }

            const payload = {
                name,

                description:
                    document
                        .getElementById(
                            'restaurantDesc'
                        )
                        ?.value
                        .trim() || null,

                address:
                    document
                        .getElementById(
                            'restaurantLocation'
                        )
                        ?.value
                        .trim() || null,

                google_maps_url:
                    document
                        .getElementById(
                            'restaurantGoogleMapsUrl'
                        )
                        ?.value
                        .trim() || null,

                logo_url:
                    uploadedLogoUrl ||
                    document
                        .getElementById(
                            'restaurantLogo'
                        )
                        ?.value ||
                    null,

                phone: null
            };

            if (!isGoogleMapsUrl(payload.google_maps_url)) {
                showToast('أدخل رابط HTTPS صالحاً من خرائط Google.', 'warning');
                return;
            }


            const data = await apiRequest(
                '/api/restaurant/me',
                {
                    method: 'PUT',

                    body:
                        JSON.stringify(
                            payload
                        )
                }
            );

            const restaurant =
                data.restaurant;



            window.currentRestaurantSlug =
                restaurant.slug || '';

            if (window.RateMeApp?.state) {
                window.RateMeApp.state.currentRestaurantSlug =
                    restaurant.slug || '';
            }

            const welcomeMessage =
                document.getElementById(
                    'welcomeMsg'
                );

            if (welcomeMessage) {
                welcomeMessage.innerText =
                    `مرحبًا بك، ${restaurant.name} 👋`;
            }

            const logoInput =
                document.getElementById(
                    'restaurantLogo'
                );

            if (logoInput) {
                logoInput.value =
                    restaurant.logo_url || '';
            }

            updateRestaurantLogoPreview(
                restaurant.logo_url
            );

            showToast(
                getMessage(
                    'RESTAURANT.SAVED',
                    'تم حفظ بيانات المطعم بنجاح.'
                ),
                'success'
            );

        } catch (error) {
            if (error?.status === 401) {
                return;
            }
            console.error(
                'Save restaurant error:',
                error
            );

            showToast(
                error?.isImageUploadError
                    ? error.message
                    : getMessage(
                        'RESTAURANT.SAVE_ERROR',
                        'تعذر حفظ بيانات المطعم. يرجى المحاولة مجددًا.'
                    ),
                'error'
            );

        } finally {
            button.disabled = false;
            renderMarkup(button, originalContent);
        }
    }


    document
        .getElementById(
            'saveRestaurantBtn'
        )
        ?.addEventListener(
            'click',
            saveRestaurant
        );


    window.loadRestaurant =
        loadRestaurant;

    window.saveRestaurant =
        saveRestaurant;


    window.RateMeApp =
        window.RateMeApp || {};

    window.RateMeApp.restaurant = {
        load: loadRestaurant,
        save: saveRestaurant,
        updateLogoPreview:
            updateRestaurantLogoPreview
    };

})();