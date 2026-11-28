// WebView2 receives keyboard input before the native Steam surface has focus.
window.addEventListener('keydown', event => {
    if (event.code !== 'Tab' || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) {
        window.__TAURI__.core.invoke('open_steam_overlay')
            .catch(error => console.error('Steam Overlay:', error));
    }
}, true);
