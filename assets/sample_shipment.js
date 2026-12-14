import { BarcodeFormat, BrowserMultiFormatReader } from '@zxing/browser';
import { DecodeHintType } from '@zxing/library';
import './css/sample_shipment.css';

const root = document.querySelector('[data-sample-app]');

if (root) {
    const authenticated = root.dataset.authenticated === 'true';
    const internalConsumption = root.dataset.internalConsumption === 'true';
    const storagePrefix = internalConsumption ? 'lns-internal-consumption' : 'lns-sample-shipment';
    const CART_KEY = `${storagePrefix}-cart-v1`;
    const TOKEN_KEY = `${storagePrefix}-token-v1`;
    const toast = root.querySelector('[data-toast]');
    let toastTimer;
    let installPrompt;

    const showToast = (message, type = 'success') => {
        if (!toast) return;
        window.clearTimeout(toastTimer);
        toast.textContent = message;
        toast.dataset.type = type;
        toast.hidden = false;
        toastTimer = window.setTimeout(() => {
            toast.hidden = true;
        }, 3200);
    };

    const readJson = async (response) => {
        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            const error = new Error(data.message || 'Une erreur inattendue est survenue.');
            error.status = response.status;
            error.data = data;
            throw error;
        }

        return data;
    };

    window.addEventListener('beforeinstallprompt', (event) => {
        event.preventDefault();
        installPrompt = event;
        const button = root.querySelector('[data-install-button]');
        if (button) button.hidden = false;
    });

    root.querySelector('[data-install-button]')?.addEventListener('click', async () => {
        if (!installPrompt) return;
        await installPrompt.prompt();
        installPrompt = null;
        root.querySelector('[data-install-button]').hidden = true;
    });

    if ('serviceWorker' in navigator) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register(root.dataset.serviceWorker, { scope: root.dataset.pwaScope }).catch(() => {});
        });
    }

    if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !window.matchMedia('(display-mode: standalone)').matches) {
        const installHelp = root.querySelector('[data-install-help]');
        if (installHelp) installHelp.hidden = false;
    }

    if (!authenticated) {
        const pinForm = root.querySelector('[data-pin-form]');
        const pinError = root.querySelector('[data-pin-error]');

        pinForm?.addEventListener('submit', async (event) => {
            event.preventDefault();
            const button = pinForm.querySelector('button[type="submit"]');
            const pin = pinForm.elements.pin.value.trim();
            pinError.textContent = '';

            if (!pin) {
                pinError.textContent = 'Saisissez le code d’accès.';
                return;
            }

            button.disabled = true;

            try {
                const response = await fetch(root.dataset.authUrl, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({ pin, csrfToken: root.dataset.authCsrf }),
                });
                await readJson(response);
                window.location.reload();
            } catch (error) {
                pinError.textContent = error.message;
                button.disabled = false;
            }
        });
    } else {
        let cart = loadCart();
        let currentStep = internalConsumption ? 1 : 0;
        let submitting = false;
        let activeRequestToken = localStorage.getItem(TOKEN_KEY);
        let draftGeneration = 0;
        let cameraStream = null;
        let scanTimer = null;
        let barcodeDetector = null;
        const scanCanvas = document.createElement('canvas');
        const ZOOM_KEY = `${storagePrefix}-zoom-v1`;
        let scannerBusy = false;
        let lastScannedCode = '';
        let lastScannedAt = 0;
        let highlightReference = null;
        let sheetItem = null;
        const codeReader = new BrowserMultiFormatReader(new Map([
            [DecodeHintType.POSSIBLE_FORMATS, [BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E, BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.ITF]],
            [DecodeHintType.TRY_HARDER, true],
        ]));

        const cartElement = root.querySelector('[data-cart]');
        const cartEmpty = root.querySelector('[data-cart-empty]');
        const cartCount = root.querySelector('[data-cart-count]');
        const cartSummary = root.querySelector('[data-cart-summary]');
        const nextProducts = root.querySelector('[data-next-products]');
        const searchForm = root.querySelector('[data-product-search]');
        const searchInput = root.querySelector('[data-search-input]');
        const searchResults = root.querySelector('[data-search-results]');
        const recipientForm = root.querySelector('[data-recipient-form]');
        const representativeForm = root.querySelector('[data-representative-form]');
        const representativeSelect = root.querySelector('[data-representative-select]');
        const cameraModal = root.querySelector('[data-camera-modal]');
        const cameraVideo = root.querySelector('[data-camera-video]');
        const cameraStatus = root.querySelector('[data-camera-status]');
        const cameraCount = root.querySelector('[data-camera-count]');
        const scanSheet = root.querySelector('[data-scan-sheet]');
        const scanExpiry = root.querySelector('[data-scan-expiry]');
        const scanError = root.querySelector('[data-scan-error]');

        function isoToDisplay(iso) {
            return iso ? iso.split('-').reverse().join('/') : '';
        }

        function maskDate(value) {
            const digits = value.replace(/\D/g, '').slice(0, 8);
            if (digits.length > 4) return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
            if (digits.length > 2) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
            return digits;
        }

        // Accepte JJ/MM/AA ou JJ/MM/AAAA et retourne AAAA-MM-JJ, ou null si invalide.
        function parseDate(value) {
            const digits = value.replace(/\D/g, '');
            if (digits.length !== 6 && digits.length !== 8) return null;
            const day = Number(digits.slice(0, 2));
            const month = Number(digits.slice(2, 4));
            const year = Number(digits.length === 6 ? `20${digits.slice(4)}` : digits.slice(4));
            const date = new Date(year, month - 1, day);
            if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
            return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        }

        function loadCart() {
            try {
                const stored = JSON.parse(localStorage.getItem(CART_KEY) || '[]');
                return Array.isArray(stored)
                    ? stored.filter((item) => item && item.reference && Number(item.quantity) > 0)
                    : [];
            } catch {
                return [];
            }
        }

        function saveCart() {
            if (cart.length) localStorage.setItem(CART_KEY, JSON.stringify(cart));
            else localStorage.removeItem(CART_KEY);
        }

        function totalQuantity() {
            return cart.reduce((total, item) => total + item.quantity, 0);
        }

        function renderCart() {
            cartElement.replaceChildren();
            const quantity = totalQuantity();
            const missingDates = cart.filter((item) => !item.expiryDate).length;
            cartCount.textContent = String(quantity);
            cartSummary.textContent = quantity === 0
                ? 'Aucun produit pour le moment'
                : `${quantity} ${internalConsumption ? 'produit' : 'échantillon'}${quantity > 1 ? 's' : ''} · ${cart.length} référence${cart.length > 1 ? 's' : ''}${missingDates ? ` · ${missingDates} date${missingDates > 1 ? 's' : ''} manquante${missingDates > 1 ? 's' : ''}` : ''}`;
            if (cameraCount) cameraCount.textContent = `${quantity} produit${quantity > 1 ? 's' : ''} scanné${quantity > 1 ? 's' : ''}`;
            cartEmpty.hidden = cart.length > 0;
            nextProducts.disabled = cart.length === 0;

            cart.forEach((item, index) => {
                const row = document.createElement('article');
                row.className = 'sample-cart-item';
                row.classList.toggle('is-new', item.reference === highlightReference);
                row.classList.toggle('is-missing-date', !item.expiryDate);
                row.dataset.reference = item.reference;

                const identity = document.createElement('div');
                identity.className = 'sample-cart-item__identity';
                const icon = document.createElement('span');
                icon.textContent = item.reference.slice(0, 2).toUpperCase();
                const copy = document.createElement('div');
                const title = document.createElement('strong');
                title.textContent = item.designation || item.reference;
                const reference = document.createElement('small');
                reference.textContent = `${item.reference}${item.barcode ? ` · ${item.barcode}` : ''}`;
                copy.append(title, reference);
                identity.append(icon, copy);

                const quantityControl = document.createElement('div');
                quantityControl.className = 'sample-quantity';
                quantityControl.innerHTML = `
                    <button type="button" data-cart-action="decrease" aria-label="Diminuer">−</button>
                    <strong>${item.quantity}</strong>
                    <button type="button" data-cart-action="increase" aria-label="Augmenter">+</button>
                `;
                const remove = document.createElement('button');
                remove.type = 'button';
                remove.className = 'sample-cart-item__remove';
                remove.dataset.cartAction = 'remove';
                remove.setAttribute('aria-label', `Supprimer ${item.reference}`);
                remove.textContent = '×';

                const expiry = document.createElement('div');
                expiry.className = 'sample-cart-item__expiry';
                const expiryLabel = document.createElement('label');
                expiryLabel.htmlFor = `sample-expiry-${index}`;
                expiryLabel.textContent = 'Péremption';
                const dateWrapper = document.createElement('div');
                dateWrapper.className = 'sample-date-input';
                dateWrapper.innerHTML = `
                    <input type="text" inputmode="numeric" autocomplete="off" placeholder="JJ/MM/AAAA" maxlength="10" data-expiry-date data-date-mask>
                    <span class="sample-date-input__picker">
                        <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="3"/><path d="M8 3v4m8-4v4M4 10h16"/></svg>
                        <input type="date" tabindex="-1" aria-label="Choisir dans le calendrier" data-date-native>
                    </span>
                `;
                const expiryInput = dateWrapper.querySelector('[data-expiry-date]');
                expiryInput.id = expiryLabel.htmlFor;
                expiryInput.value = isoToDisplay(item.expiryDate);
                const expiryError = document.createElement('p');
                expiryError.className = 'sample-field-error';
                expiryError.dataset.errorFor = `lines.${index}.expiryDate`;
                expiry.append(expiryLabel, dateWrapper, expiryError);

                row.append(identity, quantityControl, remove, expiry);
                cartElement.append(row);
            });

            highlightReference = null;
            saveCart();
        }

        // Ajoute (ou incrémente) le produit et le remonte en tête de liste.
        function addProduct(product) {
            if (submitting || currentStep !== 1) return null;
            let item = cart.find((candidate) => candidate.reference === product.reference);
            const isNew = !item;

            if (item) {
                item.quantity = Math.min(999, item.quantity + 1);
                cart = [item, ...cart.filter((candidate) => candidate !== item)];
            } else {
                item = {
                    reference: product.reference,
                    designation: product.designation || product.reference,
                    barcode: product.barcode || null,
                    quantity: 1,
                    expiryDate: '',
                };
                cart.unshift(item);
            }

            highlightReference = item.reference;
            renderCart();
            signalSuccess();
            if (cameraModal.hidden) showToast(`${product.reference} ajouté${internalConsumption ? ' à votre consommation.' : ' à l’envoi.'}`);
            return { item, isNew };
        }

        // Après un ajout hors caméra : on place le curseur sur la date si elle manque.
        function focusFirstRowDate(added) {
            searchInput.value = '';
            searchResults.hidden = true;
            if (added && !added.item.expiryDate) cartElement.querySelector('[data-expiry-date]')?.focus();
            else searchInput.focus();
        }

        function signalSuccess() {
            if (navigator.vibrate) navigator.vibrate(70);

            try {
                const AudioContext = window.AudioContext || window.webkitAudioContext;
                const context = new AudioContext();
                const oscillator = context.createOscillator();
                const gain = context.createGain();
                oscillator.frequency.value = 880;
                gain.gain.setValueAtTime(0.06, context.currentTime);
                gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.12);
                oscillator.connect(gain).connect(context.destination);
                oscillator.start();
                oscillator.stop(context.currentTime + 0.12);
            } catch {
                // Le retour visuel et la vibration restent disponibles.
            }
        }

        async function lookupBarcode(code) {
            const url = new URL(root.dataset.productsUrl, window.location.origin);
            url.searchParams.set('query', code);
            url.searchParams.set('mode', 'barcode');
            const response = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
            return readJson(response);
        }

        async function searchProducts(query) {
            const url = new URL(root.dataset.productsUrl, window.location.origin);
            url.searchParams.set('query', query);
            const response = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
            return readJson(response);
        }

        function renderSearchResults(products) {
            searchResults.replaceChildren();
            searchResults.hidden = false;

            if (!products.length) {
                const empty = document.createElement('p');
                empty.className = 'sample-search-results__empty';
                empty.textContent = 'Aucun produit trouvé.';
                searchResults.append(empty);
                return;
            }

            products.forEach((product) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.className = 'sample-search-result';
                button.dataset.product = JSON.stringify(product);
                const copy = document.createElement('span');
                const title = document.createElement('strong');
                title.textContent = product.designation || product.reference;
                const detail = document.createElement('small');
                detail.textContent = `${product.reference}${product.barcode ? ` · ${product.barcode}` : ' · sans code-barres'}`;
                copy.append(title, detail);
                const plus = document.createElement('b');
                plus.textContent = '+';
                button.append(copy, plus);
                searchResults.append(button);
            });
        }

        searchForm?.addEventListener('submit', async (event) => {
            event.preventDefault();
            const query = searchInput.value.trim();
            if (!query) return;
            const generation = draftGeneration;

            searchForm.classList.add('is-loading');
            try {
                // Douchette : un code-barres est ajouté directement, sans passer par la liste.
                if (/^\d{6,14}$/.test(query)) {
                    try {
                        const data = await lookupBarcode(query);
                        if (generation !== draftGeneration || currentStep !== 1) return;
                        focusFirstRowDate(addProduct(data.product));
                        return;
                    } catch (error) {
                        if (error.status !== 404) throw error;
                    }
                }

                const data = await searchProducts(query);
                if (generation !== draftGeneration || currentStep !== 1) return;
                renderSearchResults(data.products || []);
            } catch (error) {
                showToast(error.message, 'error');
                if (error.status === 401) window.location.reload();
            } finally {
                searchForm.classList.remove('is-loading');
            }
        });

        searchResults?.addEventListener('click', (event) => {
            const button = event.target.closest('[data-product]');
            if (!button) return;
            focusFirstRowDate(addProduct(JSON.parse(button.dataset.product)));
        });

        cartElement?.addEventListener('click', (event) => {
            if (submitting) return;
            const button = event.target.closest('[data-cart-action]');
            const row = event.target.closest('[data-reference]');
            if (!button || !row) return;
            const item = cart.find((candidate) => candidate.reference === row.dataset.reference);
            if (!item) return;

            if (button.dataset.cartAction === 'increase') item.quantity = Math.min(999, item.quantity + 1);
            if (button.dataset.cartAction === 'decrease') item.quantity -= 1;
            if (button.dataset.cartAction === 'remove' || item.quantity < 1) {
                cart = cart.filter((candidate) => candidate.reference !== item.reference);
            }
            renderCart();
        });

        // Saisie de date masquée (JJ/MM/AAAA) + calendrier natif, partagé entre la liste et le scanner.
        root.addEventListener('input', (event) => {
            if (event.target.matches('[data-date-mask]')) {
                event.target.value = maskDate(event.target.value);
            } else if (event.target.matches('[data-date-native]')) {
                const text = event.target.closest('.sample-date-input').querySelector('[data-date-mask]');
                text.value = isoToDisplay(event.target.value);
                text.dispatchEvent(new Event('input', { bubbles: true }));
            }
        });
        root.addEventListener('click', (event) => {
            const native = event.target.closest('[data-date-native]');
            if (!native) return;
            native.value = parseDate(native.closest('.sample-date-input').querySelector('[data-date-mask]').value) || '';
            try { native.showPicker(); } catch { /* le navigateur ouvre le sélecteur seul */ }
        });

        cartElement?.addEventListener('input', (event) => {
            if (!event.target.matches('[data-expiry-date]')) return;
            const row = event.target.closest('[data-reference]');
            const item = cart.find((candidate) => candidate.reference === row.dataset.reference);
            if (!item) return;
            item.expiryDate = parseDate(event.target.value) || '';
            row.classList.toggle('is-missing-date', !item.expiryDate);
            row.querySelector('[data-error-for]').textContent = '';
            saveCart();
        });
        cartElement?.addEventListener('focusout', (event) => {
            if (!event.target.matches('[data-expiry-date]') || !event.target.value) return;
            if (!parseDate(event.target.value)) event.target.closest('[data-reference]').querySelector('[data-error-for]').textContent = 'Date invalide (JJ/MM/AAAA).';
        });
        cartElement?.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter' || !event.target.matches('[data-expiry-date]')) return;
            event.preventDefault();
            searchInput.focus();
        });

        function validateProducts() {
            if (!cart.length) return false;
            const rows = Array.from(cartElement.querySelectorAll('[data-reference]'));
            let firstInvalid = null;
            cart.forEach((item, index) => {
                if (item.expiryDate) return;
                rows[index].querySelector('[data-error-for]').textContent = 'Date de péremption obligatoire.';
                firstInvalid ??= rows[index].querySelector('[data-expiry-date]');
            });
            if (!firstInvalid) return true;
            firstInvalid.focus();
            firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
            showToast('Renseignez toutes les dates de péremption.', 'error');
            return false;
        }

        function goToStep(step) {
            currentStep = step;
            root.querySelector('[data-progress]').hidden = step === 0 || step === 4;
            const selectedRepresentative = root.querySelector('[data-selected-representative]');
            if (selectedRepresentative) {
                selectedRepresentative.hidden = step === 0 || step === 4;
                selectedRepresentative.textContent = representativeSelect.value ? `Représentant : ${representativeSelect.selectedOptions[0].textContent}` : '';
            }
            if (step === 3) root.querySelector('[data-submit-shipment]').disabled = submitting || !cart.length;
            root.querySelectorAll('[data-step]').forEach((panel) => {
                panel.classList.toggle('is-active', Number(panel.dataset.step) === step);
            });
            root.querySelectorAll('[data-progress-step]').forEach((indicator) => {
                const indicatorStep = Number(indicator.dataset.progressStep);
                indicator.classList.toggle('is-active', indicatorStep === step);
                indicator.classList.toggle('is-done', indicatorStep < step);
            });
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }

        function recipientData() {
            if (internalConsumption) return {};
            return Object.fromEntries(Array.from(new FormData(recipientForm).entries()).map(([key, value]) => [key, value.trim()]));
        }

        function clearFieldErrors() {
            root.querySelectorAll('[data-error-for]').forEach((element) => {
                element.textContent = '';
            });
        }

        function renderReview() {
            if (!internalConsumption) root.querySelector('[data-review-representative]').textContent = `Représentant : ${representativeSelect.selectedOptions[0].textContent}`;
            const recipient = recipientData();
            const recipientBox = root.querySelector('[data-review-recipient]');
            const productsBox = root.querySelector('[data-review-products]');
            recipientBox?.replaceChildren();
            productsBox.replaceChildren();

            if (!internalConsumption) {
                const company = document.createElement('strong');
                company.textContent = recipient.company;
                const address = document.createElement('p');
                address.textContent = [recipient.contactName, recipient.address, recipient.addressComplement, `${recipient.postalCode} ${recipient.city}`, recipient.country]
                    .filter(Boolean)
                    .join('\n');
                const contacts = document.createElement('small');
                contacts.textContent = [recipient.phone, recipient.email].filter(Boolean).join(' · ');
                recipientBox.append(company, address);
                if (contacts.textContent) recipientBox.append(contacts);
            }

            cart.forEach((item) => {
                const row = document.createElement('div');
                const copy = document.createElement('span');
                const title = document.createElement('strong');
                title.textContent = item.designation || item.reference;
                const reference = document.createElement('small');
                reference.textContent = `${item.reference} · Péremption : ${item.expiryDate.split('-').reverse().join('/')}`;
                copy.append(title, reference);
                const quantity = document.createElement('b');
                quantity.textContent = `× ${item.quantity}`;
                row.append(copy, quantity);
                productsBox.append(row);
            });
        }

        representativeForm?.addEventListener('submit', (event) => {
            event.preventDefault();
            if (!representativeForm.reportValidity()) return;
            goToStep(1);
            searchInput.focus();
        });
        root.querySelector('[data-back-representative]')?.addEventListener('click', () => {
            if (!submitting) goToStep(0);
        });
        root.querySelector('[data-next-products]')?.addEventListener('click', () => {
            if (!validateProducts()) return;
            if (internalConsumption) renderReview();
            goToStep(internalConsumption ? 3 : 2);
        });
        root.querySelector('[data-back-products]')?.addEventListener('click', () => { if (!submitting) goToStep(1); });
        root.querySelector('[data-back-recipient]')?.addEventListener('click', () => { if (!submitting) goToStep(internalConsumption ? 1 : 2); });
        root.querySelector('[data-next-recipient]')?.addEventListener('click', () => {
            clearFieldErrors();
            if (!recipientForm.reportValidity()) return;
            renderReview();
            goToStep(3);
        });

        function requestToken() {
            if (!activeRequestToken) {
                activeRequestToken = localStorage.getItem(TOKEN_KEY) || window.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
                localStorage.setItem(TOKEN_KEY, activeRequestToken);
            }
            return activeRequestToken;
        }

        function resetDraft() {
            draftGeneration += 1;
            closeCamera();
            cart = [];
            activeRequestToken = null;
            localStorage.removeItem(TOKEN_KEY);
            recipientForm?.reset();
            representativeForm?.reset();
            searchForm.reset();
            searchResults.replaceChildren();
            searchResults.hidden = true;
            root.querySelector('[data-review-recipient]')?.replaceChildren();
            root.querySelector('[data-review-products]').replaceChildren();
            if (!internalConsumption) {
                root.querySelector('[data-review-representative]').textContent = '';
                root.querySelector('[data-selected-representative]').textContent = '';
            }
            root.querySelector('[data-submit-error]').hidden = true;
            root.querySelector('[data-submit-error]').textContent = '';
            root.querySelector('[data-success-reference]').textContent = '—';
            root.querySelector('[data-success-sage]').textContent = '';
            root.querySelector('[data-success-sage]').hidden = true;
            lastScannedCode = '';
            lastScannedAt = 0;
            clearFieldErrors();
            renderCart();
        }

        root.querySelector('[data-submit-shipment]')?.addEventListener('click', async () => {
            if (submitting || currentStep !== 3 || !cart.length) return;
            if (!internalConsumption && !representativeForm.reportValidity()) { goToStep(0); return; }
            if (!validateProducts()) { goToStep(1); return; }
            if (!internalConsumption && !recipientForm.reportValidity()) { goToStep(2); return; }
            submitting = true;
            const generation = draftGeneration;
            const button = root.querySelector('[data-submit-shipment]');
            const submitError = root.querySelector('[data-submit-error]');
            const label = root.querySelector('[data-submit-label]');
            clearFieldErrors();
            submitError.hidden = true;
            button.disabled = true;
            button.classList.add('is-loading');
            label.textContent = 'Création en cours…';

            try {
                const response = await fetch(root.dataset.submitUrl, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                    body: JSON.stringify({
                        ...recipientData(),
                        requestToken: requestToken(),
                        csrfToken: root.dataset.submitCsrf,
                        ...(!internalConsumption ? { representativeId: representativeSelect.value } : {}),
                        lines: cart.map((item) => ({ reference: item.reference, quantity: item.quantity, expiryDate: item.expiryDate })),
                    }),
                });
                const data = await readJson(response);
                if (generation !== draftGeneration) return;
                resetDraft();
                root.querySelector('[data-success-reference]').textContent = data.reference;
                const sageDocument = root.querySelector('[data-success-sage]');
                if (data.sageDocument) {
                    sageDocument.textContent = `Document Sage : ${data.sageDocument}`;
                    sageDocument.hidden = false;
                }
                goToStep(4);
            } catch (error) {
                if (generation !== draftGeneration) return;
                if (error.status === 401) {
                    window.location.reload();
                    return;
                }

                const errors = error.data?.errors || {};
                Object.entries(errors).forEach(([field, message]) => {
                    const target = root.querySelector(`[data-error-for="${CSS.escape(field)}"]`);
                    if (target) target.textContent = message;
                });
                submitError.textContent = error.message;
                submitError.hidden = false;
            } finally {
                submitting = false;
                button.disabled = currentStep !== 3 || !cart.length;
                button.classList.remove('is-loading');
                label.textContent = internalConsumption ? 'Envoyer à Sage' : 'Créer le BC Sage';
            }
        });

        root.querySelector('[data-new-shipment]')?.addEventListener('click', () => {
            goToStep(internalConsumption ? 1 : 0);
            if (internalConsumption) searchInput.focus();
            else representativeSelect.focus();
        });

        window.addEventListener('storage', (event) => {
            if (event.key === TOKEN_KEY && event.newValue === null && (!activeRequestToken || event.oldValue === activeRequestToken)) {
                resetDraft();
                goToStep(internalConsumption ? 1 : 0);
            }
        });
        window.addEventListener('pageshow', (event) => {
            if (event.persisted && !localStorage.getItem(CART_KEY)) {
                resetDraft();
                goToStep(internalConsumption ? 1 : 0);
            }
        });

        async function handleScannedCode(code) {
            const now = Date.now();
            if (!code || (code === lastScannedCode && now - lastScannedAt < 1500)) return;
            lastScannedCode = code;
            lastScannedAt = now;
            scannerBusy = true;
            const generation = draftGeneration;
            cameraStatus.textContent = `Code détecté : ${code}`;

            let sheetOpened = false;
            try {
                const data = await lookupBarcode(code);
                if (generation !== draftGeneration || currentStep !== 1 || cameraModal.hidden) return;
                const added = addProduct(data.product);
                if (added) {
                    openScanSheet(added.item, added.isNew);
                    sheetOpened = true;
                }
            } catch (error) {
                cameraStatus.textContent = error.message;
                cameraStatus.dataset.type = 'error';
                if (error.status === 401) window.location.reload();
            } finally {
                // Le scan reste en pause tant que la date n'est pas validée.
                if (!sheetOpened) {
                    window.setTimeout(() => {
                        scannerBusy = false;
                    }, 450);
                }
            }
        }

        async function getBarcodeDetector() {
            if (barcodeDetector !== null || !('BarcodeDetector' in window)) return barcodeDetector;
            try {
                const wanted = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf'];
                const supported = await window.BarcodeDetector.getSupportedFormats();
                const formats = wanted.filter((format) => supported.includes(format));
                barcodeDetector = formats.length ? new window.BarcodeDetector({ formats }) : false;
            } catch {
                barcodeDetector = false;
            }
            return barcodeDetector;
        }

        // Lit une image : détecteur natif du téléphone si disponible, sinon ZXing sur la zone centrale.
        async function detectFrame() {
            const detector = await getBarcodeDetector();
            if (detector) {
                const codes = await detector.detect(cameraVideo);
                return codes[0]?.rawValue?.trim() || '';
            }

            const width = cameraVideo.videoWidth;
            const height = cameraVideo.videoHeight;
            if (!width || !height) return '';
            const cropWidth = Math.round(width * 0.8);
            const cropHeight = Math.round(height * 0.5);
            scanCanvas.width = cropWidth;
            scanCanvas.height = cropHeight;
            scanCanvas.getContext('2d', { willReadFrequently: true })
                .drawImage(cameraVideo, (width - cropWidth) / 2, (height - cropHeight) / 2, cropWidth, cropHeight, 0, 0, cropWidth, cropHeight);
            try {
                return codeReader.decodeFromCanvas(scanCanvas).getText().trim();
            } catch {
                return '';
            }
        }

        async function scanLoop() {
            if (!cameraStream) return;
            if (!scannerBusy && cameraVideo.readyState >= 2) {
                try {
                    const code = await detectFrame();
                    if (code && cameraStream && !scannerBusy) await handleScannedCode(code);
                } catch {
                    // Image illisible : on réessaie à l'image suivante.
                }
            }
            if (cameraStream) scanTimer = window.setTimeout(scanLoop, 100);
        }

        function videoTrack() {
            return cameraStream?.getVideoTracks()[0] || null;
        }

        async function applyTrackSettings(settings) {
            try {
                await videoTrack()?.applyConstraints({ advanced: [settings] });
            } catch {
                // Réglage non pris en charge par cet appareil.
            }
        }

        function setupCameraTools() {
            const track = videoTrack();
            const capabilities = track?.getCapabilities?.() || {};
            const zoomBox = root.querySelector('[data-camera-zoom]');
            const torch = root.querySelector('[data-camera-torch]');

            if (capabilities.focusMode?.includes('continuous')) applyTrackSettings({ focusMode: 'continuous' });

            zoomBox.replaceChildren();
            zoomBox.hidden = !capabilities.zoom || capabilities.zoom.max < 1.5;
            if (!zoomBox.hidden) {
                const levels = [1, 2, 3].filter((level) => level >= capabilities.zoom.min && level <= capabilities.zoom.max);
                const saved = Number(localStorage.getItem(ZOOM_KEY));
                const initial = levels.includes(saved) ? saved : (levels.includes(2) ? 2 : levels[0]);
                levels.forEach((level) => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.dataset.zoom = String(level);
                    button.textContent = `${level}×`;
                    button.classList.toggle('is-active', level === initial);
                    zoomBox.append(button);
                });
                applyTrackSettings({ zoom: initial });
            }

            torch.hidden = !capabilities.torch;
            torch.classList.remove('is-active');
        }

        root.querySelector('[data-camera-zoom]')?.addEventListener('click', (event) => {
            const button = event.target.closest('[data-zoom]');
            if (!button) return;
            const level = Number(button.dataset.zoom);
            applyTrackSettings({ zoom: level });
            localStorage.setItem(ZOOM_KEY, String(level));
            button.parentElement.querySelectorAll('[data-zoom]').forEach((candidate) => candidate.classList.toggle('is-active', candidate === button));
        });

        root.querySelector('[data-camera-torch]')?.addEventListener('click', (event) => {
            const button = event.currentTarget;
            button.classList.toggle('is-active');
            applyTrackSettings({ torch: button.classList.contains('is-active') });
        });

        // Toucher l'image relance la mise au point.
        root.querySelector('[data-camera-viewport]')?.addEventListener('click', async () => {
            const modes = videoTrack()?.getCapabilities?.().focusMode || [];
            if (!modes.length) return;
            cameraStatus.textContent = 'Mise au point…';
            if (modes.includes('single-shot')) await applyTrackSettings({ focusMode: 'single-shot' });
            if (modes.includes('continuous')) window.setTimeout(() => applyTrackSettings({ focusMode: 'continuous' }), 800);
            if (!sheetItem) cameraStatus.textContent = 'Caméra active · présentez un code-barres';
        });

        async function openCamera() {
            cameraModal.hidden = false;
            document.body.classList.add('sample-modal-open');
            cameraStatus.textContent = 'Autorisation de la caméra en cours…';
            cameraStatus.dataset.type = '';
            const generation = draftGeneration;

            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    audio: false,
                    video: {
                        facingMode: { ideal: 'environment' },
                        width: { ideal: 1920 },
                        height: { ideal: 1080 },
                    },
                });
                if (cameraModal.hidden || generation !== draftGeneration) {
                    stream.getTracks().forEach((track) => track.stop());
                    return;
                }
                cameraStream = stream;
                cameraVideo.srcObject = stream;
                await cameraVideo.play();
                setupCameraTools();
                cameraStatus.textContent = 'Caméra active · présentez un code-barres';
                scanLoop();
            } catch {
                cameraStatus.textContent = 'Impossible d’ouvrir la caméra. Vérifiez son autorisation ou utilisez la saisie manuelle.';
                cameraStatus.dataset.type = 'error';
            }
        }

        function openScanSheet(item, isNew) {
            sheetItem = item;
            scanSheet.querySelector('[data-scan-title]').textContent = item.designation || item.reference;
            scanSheet.querySelector('[data-scan-detail]').textContent = `${item.reference}${item.barcode ? ` · ${item.barcode}` : ''}`;
            const badge = scanSheet.querySelector('[data-scan-badge]');
            badge.textContent = isNew ? 'Nouveau produit' : 'Déjà scanné · +1';
            badge.dataset.type = isNew ? 'new' : 'repeat';
            scanSheet.querySelector('[data-scan-quantity-value]').textContent = String(item.quantity);
            scanExpiry.value = isoToDisplay(item.expiryDate);
            scanError.textContent = '';
            cameraStatus.textContent = 'Scan en pause · saisissez la date';
            cameraStatus.dataset.type = 'success';
            scanSheet.hidden = false;
            cameraModal.classList.add('has-sheet');
            scanExpiry.focus();
            if (item.expiryDate) scanExpiry.select();
        }

        function closeScanSheet() {
            sheetItem = null;
            scanSheet.hidden = true;
            cameraModal.classList.remove('has-sheet');
            lastScannedAt = Date.now();
            scannerBusy = false;
            cameraStatus.textContent = 'Présentez le code-barres suivant';
            cameraStatus.dataset.type = '';
        }

        scanSheet?.addEventListener('submit', (event) => {
            event.preventDefault();
            if (!sheetItem) return;
            const iso = parseDate(scanExpiry.value);
            if (!iso) {
                scanError.textContent = scanExpiry.value ? 'Date invalide (JJ/MM/AAAA).' : 'Saisissez la date ou choisissez « Plus tard ».';
                scanExpiry.focus();
                return;
            }
            sheetItem.expiryDate = iso;
            renderCart();
            closeScanSheet();
        });
        scanSheet?.querySelector('[data-scan-skip]').addEventListener('click', closeScanSheet);
        scanSheet?.addEventListener('click', (event) => {
            const step = event.target.closest('[data-scan-step]');
            if (!step || !sheetItem) return;
            sheetItem.quantity = Math.min(999, Math.max(1, sheetItem.quantity + Number(step.dataset.scanStep)));
            scanSheet.querySelector('[data-scan-quantity-value]').textContent = String(sheetItem.quantity);
            renderCart();
        });

        function closeCamera() {
            if (sheetItem) closeScanSheet();
            window.clearTimeout(scanTimer);
            cameraStream?.getTracks().forEach((track) => track.stop());
            cameraStream = null;
            cameraVideo.srcObject = null;
            cameraModal.hidden = true;
            document.body.classList.remove('sample-modal-open');
            searchInput.focus();
        }

        root.querySelector('[data-open-camera]')?.addEventListener('click', openCamera);
        root.querySelectorAll('[data-close-camera]').forEach((button) => button.addEventListener('click', closeCamera));

        const updateOnlineStatus = () => {
            const status = root.querySelector('[data-online-status]');
            if (!status) return;
            status.classList.toggle('is-offline', !navigator.onLine);
            status.querySelector('strong').textContent = navigator.onLine ? 'En ligne' : 'Hors ligne';
        };
        window.addEventListener('online', updateOnlineStatus);
        window.addEventListener('offline', updateOnlineStatus);
        updateOnlineStatus();
        renderCart();
        goToStep(currentStep);
    }
}
