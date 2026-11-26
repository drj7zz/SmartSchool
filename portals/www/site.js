const year = document.getElementById('year');
if (year) year.textContent = String(new Date().getFullYear());

const rootHost = location.hostname.replace(/^(www|office|staff|portal)\./, '');
const port = location.port ? `:${location.port}` : '';
document.querySelectorAll('[data-portal]').forEach((link) => {
  link.href = `${location.protocol}//${link.dataset.portal}.${rootHost}${port}/`;
});

const currentPage = location.pathname.split('/').pop() || 'index.html';
document.querySelectorAll('.main-nav a[data-page]').forEach((link) => {
  if (link.dataset.page === currentPage) link.setAttribute('aria-current', 'page');
});

const siteHeader = document.querySelector('.site-header');
const mobileNavToggle = document.querySelector('.mobile-nav-toggle');
if (siteHeader && mobileNavToggle) {
  const closeMenu = () => {
    siteHeader.classList.remove('menu-open');
    mobileNavToggle.setAttribute('aria-expanded', 'false');
    mobileNavToggle.setAttribute('aria-label', 'Open navigation');
  };
  mobileNavToggle.addEventListener('click', () => {
    const isOpen = siteHeader.classList.toggle('menu-open');
    mobileNavToggle.setAttribute('aria-expanded', String(isOpen));
    mobileNavToggle.setAttribute('aria-label', isOpen ? 'Close navigation' : 'Open navigation');
  });
  document.querySelectorAll('.main-nav a').forEach((link) => link.addEventListener('click', closeMenu));
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeMenu();
  });
}

async function loadNotices(container) {
  try {
    const response = await fetch('/api/notices');
    if (!response.ok) throw new Error(`Notices unavailable (HTTP ${response.status})`);
    const notices = await response.json();
    const limit = Number(container.dataset.limit);
    const visibleNotices = Number.isInteger(limit) && limit > 0 ? notices.slice(0, limit) : notices;
    container.replaceChildren();
    if (!visibleNotices.length) {
      container.textContent = 'There are no current notices.';
      return;
    }
    for (const notice of visibleNotices) {
      const item = document.createElement('article');
      item.className = 'notice-item';
      const badge = document.createElement('span');
      badge.className = `badge ${notice.kind === 'holiday' ? 'warn' : 'ok'}`;
      badge.textContent = notice.kind || 'notice';
      const title = document.createElement('strong');
      title.textContent = notice.title;
      const date = document.createElement('time');
      date.dateTime = notice.date;
      date.textContent = notice.date;
      item.append(badge, title, date);
      container.appendChild(item);
    }
  } catch (error) {
    container.textContent = error.message;
  }
}

const noticeList = document.getElementById('notice-list');
if (noticeList) void loadNotices(noticeList);

const admissionForm = document.getElementById('admission-form');
if (admissionForm) {
  admissionForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    const message = document.getElementById('admission-message');
    button.disabled = true;
    message.textContent = 'Sending enquiry…';
    try {
      const response = await fetch('/api/admissions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...Object.fromEntries(new FormData(form)),
          contact_consent: form.elements.contact_consent.checked
        })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || `Unable to send enquiry (HTTP ${response.status})`);
      form.reset();
      message.textContent = `Enquiry received (${body.id}). The school office can now review it.`;
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
}
