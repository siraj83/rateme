const reviewLocale = window.AppLocale;
let currentProducts = [];
let selectedProductName = '';

const params = new URLSearchParams(window.location.search);

const reviewParams = new URLSearchParams(window.location.search);

const restaurantSlug =
  reviewParams.get('slug');

const requestedBranchSlug =
  reviewParams.get('branch');

let selectedBranchFromLink = null;

function showReviewLinkError(text) {
  const notice = document.getElementById('reviewLinkError');
  notice.textContent = text;
  notice.hidden = false;
}

async function loadReviewBranding() {
  const logo = document.querySelector('.footer-logo');
  try {
    const response = await fetch('/api/platform-branding');
    if (!response.ok) return;
    const { branding } = await response.json();
    const url = safeWebUrl(branding?.logo_url);
    if (!logo || !url) return;
    logo.addEventListener('error', () => { logo.src = '/assets/favicon/favicon.ico'; }, { once: true });
    logo.src = url;
  } catch {
    // The bundled brand icon stays visible if branding is unavailable.
  }
}

window.addEventListener('DOMContentLoaded', async () => {
  void loadReviewBranding();
  if (!restaurantSlug) {
    showReviewLinkError('رابط التقييم غير صالح. تحقق من رمز QR.');
    return;
  }

  initStarRatings();
  await loadPublicRestaurant();
});

async function loadPublicRestaurant() {
  try {
    const publicRestaurantUrl =
      `/api/public/restaurant/${encodeURIComponent(restaurantSlug)}` +
      (
        requestedBranchSlug
          ? `?branch=${encodeURIComponent(requestedBranchSlug)}`
          : ''
      );

    const res = await fetch(publicRestaurantUrl);
    const data = await res.json();
    selectedBranchFromLink =
      data.selected_branch || null;

    if (!res.ok || !data.success || (requestedBranchSlug && !selectedBranchFromLink)) {
      showReviewLinkError(requestedBranchSlug && res.status === 404
        ? 'المطعم أو الفرع المطلوب غير موجود.'
        : res.status === 404 ? 'المطعم المطلوب غير موجود.' : 'تعذر تحميل صفحة التقييم.');
      return;
    }

    const restaurant = data.restaurant;
    currentProducts = data.products;
    window.currentBranches = data.branches || [];
    renderBranchesSelector();

    document.getElementById('restaurantInfo').style.display = 'block';
    document.getElementById('restaurantName').innerText = restaurant.name || '';
    document.getElementById('restaurantDesc').innerText = restaurant.description || '';

    const logo = document.getElementById('restaurantLogo');
    if (restaurant.logo_url) {
      logo.src = safeWebUrl(restaurant.logo_url);
      logo.style.display = 'inline-block';
    } else {
      logo.style.display = 'none';
    }

    renderProducts();

  } catch (error) {
    console.error(error);
    showReviewLinkError('تعذر تحميل صفحة التقييم. حاول مرة أخرى.');
  }
}

function renderProducts() {
  const grid = document.getElementById('productsGrid');
  renderMarkup(grid, '');

  if (!currentProducts.length) {
    renderMarkup(grid, safeMarkup`
      <div class="card" style="text-align:center;">
        لا توجد منتجات حالياً
      </div>
    `);
    return;
  }

  currentProducts.forEach(product => {
    const card = document.createElement('div');
    card.className = 'prod-card';

    renderMarkup(card, safeMarkup`
      <img
        src="${product.image_url || 'https://via.placeholder.com/300x200?text=Food'}"
        alt="${product.name}"
      >

      <h3>${product.name}</h3>

      <div class="price">
        ${product.price || ''} د.ل
      </div>

      <button class="btn" data-action="openReviewModal" data-arg="${product.id}">
        قيّم
      </button>
    `);

    grid.appendChild(card);
  });
}

function renderBranchesSelector() {
  const branchSelectGroup =
    document.getElementById('branchSelectGroup');

  const select =
    document.getElementById('branchSelect');

  const branchTitle =
    document.getElementById('selectedBranchTitle');

  if (!select) return;

  const branches =
    window.currentBranches || [];

  // إعادة بناء قائمة الفروع
  renderMarkup(select, safeMarkup`
    <option value="">اختر الفرع</option>
  `);

  branches.forEach(branch => {
    const option = document.createElement('option');

    option.value = branch.id;
    option.textContent = branch.name;

    select.appendChild(option);
  });

  // رابط خاص بفرع محدد
  if (selectedBranchFromLink) {
    select.value = selectedBranchFromLink.id;
    select.disabled = true;
    select.required = false;

    branchSelectGroup?.classList.add('hidden');

    if (branchTitle) {
      branchTitle.textContent =
        `فرع ${selectedBranchFromLink.name}`;

      branchTitle.classList.remove('hidden');
    }

    return;
  }

  // رابط عام للمطعم
  select.value = '';
  select.disabled = false;
  select.required = true;

  branchSelectGroup?.classList.remove('hidden');
  branchTitle?.classList.add('hidden');

  // حالة عدم وجود فروع
  if (branches.length === 0) {
    branchSelectGroup?.classList.add('hidden');
    select.disabled = true;
    select.required = false;
  }

  if (branches.length === 0) {
    branchSelectGroup?.classList.add('hidden');
    select.disabled = true;
    select.required = false;
    return;
  }

  if (branches.length === 1) {
    select.value = branches[0].id;
  }

}

function initStarRatings() {
  document.querySelectorAll('.star-rating').forEach(container => {
    const targetId = container.dataset.target;
    const input = document.getElementById(targetId);

    renderMarkup(container, '');

    for (let i = 1; i <= 5; i++) {
      const star = document.createElement('span');
      renderMarkup(star, '★');
      star.dataset.value = i;

      star.addEventListener('click', () => {
        input.value = i;
        updateStars(container, i);
      });

      container.appendChild(star);
    }

    updateStars(container, Number(input.value || 5));
  });
}

function updateStars(container, value) {
  container.querySelectorAll('span').forEach(star => {
    star.classList.toggle(
      'active',
      Number(star.dataset.value) <= value
    );
  });
}

function openReviewModal(productId) {
  const product = currentProducts.find(p => p.id === productId);
  selectedProductName = product ? product.name : '';

  document.getElementById('reviewProdId').value = productId;

  document.getElementById('tasteRating').value = 5;
  document.getElementById('presentationRating').value = 5;
  document.getElementById('priceRating').value = 5;

  document.querySelectorAll('.star-rating').forEach(container => {
    updateStars(container, 5);
  });

  document.getElementById('reviewModal').style.display = 'flex';
  setTimeout(() => {
    document.getElementById('reviewModal').classList.add('show');
  }, 10);
}

function closeReviewModal() {
  document.getElementById('reviewModal').classList.remove('show');
  setTimeout(() => {
    document.getElementById('reviewModal').style.display = 'none';
  }, 300);
}

document.getElementById('closeReview').addEventListener('click', closeReviewModal);

const reviewForm = document.getElementById('reviewForm');
let reviewSubmitting = false;

reviewForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  if (reviewSubmitting) return;

  const productId = document.getElementById('reviewProdId').value;

  const selectedBranchId =
    selectedBranchFromLink?.id ||
    document.getElementById('branchSelect')?.value;

  if (!selectedBranchId) {
    showToast(
      reviewLocale.REVIEWS.CHOISE_BRANCH,
      'warning'
    );
    return;
  }

  const payload = {

    customer_name:
      document.getElementById('reviewerName').value,

    branch_id: selectedBranchId,

    taste_rating:
      Number(document.getElementById('tasteRating').value),

    presentation_rating:
      Number(document.getElementById('presentationRating').value),

    price_rating:
      Number(document.getElementById('priceRating').value),

    comment:
      document.getElementById('reviewComment').value,

    visit_date:
      new Date().toISOString().slice(0, 10)

  };

  const button = reviewForm.querySelector('[type="submit"]');
  reviewSubmitting = true;
  if (button) button.disabled = true;
  try {
    const browserKey = 'rateme.review.browser';
    let browser = localStorage.getItem(browserKey);
    if (!browser) {
      browser = crypto.randomUUID();
      localStorage.setItem(browserKey, browser);
    }
    const requestKey = `rateme.review.request.${productId}`;
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)));
    const signature = Array.from(new Uint8Array(digest)).join(',');
    const previous = JSON.parse(sessionStorage.getItem(requestKey) || 'null');
    const requestId = previous?.signature === signature ? previous.id : crypto.randomUUID();
    sessionStorage.setItem(requestKey, JSON.stringify({ signature, id: requestId }));
    payload.device_token = browser;
    payload.idempotency_key = requestId;

    const res = await fetch(`/api/products/${productId}/reviews`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    const data = await res.json();

    if (!data.success) {
      showToast(
        data.message || reviewLocale.REVIEWS.SEND_ERROR,
        'error'
      );
      return;
    }

    sessionStorage.removeItem(requestKey);
    document.getElementById('reviewForm').reset();
    closeReviewModal();

    document.getElementById('thankYouModal').style.display = 'flex';
    setTimeout(() => {
      document.getElementById('thankYouModal').classList.add('show');
    }, 10);

    await loadPublicRestaurant();

  } catch (error) {
    console.error(error);
    showToast(
        reviewLocale.REVIEWS.SEND_ERROR,
        'error'
      );
  } finally {
    reviewSubmitting = false;
    if (button) button.disabled = false;
  }
});

function closeThankYouModal() {
  document.getElementById('thankYouModal').classList.remove('show');
  setTimeout(() => {
    document.getElementById('thankYouModal').style.display = 'none';
  }, 300);
}