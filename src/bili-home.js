/* ============================================================
   bili-home.js — 站内「B 站主页」链接的统一跳转（2026-12-21）
   ------------------------------------------------------------
   用法：给链接加 data-bili-home 属性，href 写网页版主页：
     <a href="https://space.bilibili.com/your-uid?spm_id_from=333.1007.0.0"
        target="_blank" rel="noopener" data-bili-home>…</a>

   桌面端：不拦截，按 target="_blank" 在新标签页打开网页版主页。
   手机端：点了直接进 B 站 App 里的主页，没装 App 再回落网页版 ——
     · iOS：加载时把 target 去掉，点击走同页 https 跳转。
       space.bilibili.com 配了 Universal Link（apple-app-site-association，
       paths 为 *），装了 App 系统直接切到 App 主页；没装则留在手机网页版，
       不会像自定义 scheme 那样弹「地址无效」。
     · Android（Chromium 内核，且不在微信 / QQ 等内置浏览器里）：
       走 intent:// 并指定 B 站包名 tv.danmaku.bili ——
       装了 App 直接进主页，没装由浏览器自动落到 browser_fallback_url（网页版）。
     · 其他手机环境（微信 / QQ 等内置浏览器、非 Chromium、HarmonyOS NEXT）：
       同页跳 https 网页版，页面自带「打开 APP」入口。
   ============================================================ */
(function () {
  var UID = 'your-uid';
  var WEB = 'https://space.bilibili.com/' + UID + '?spm_id_from=333.1007.0.0';
  var INTENT = 'intent://space/' + UID
    + '#Intent;scheme=bilibili;package=tv.danmaku.bili;'
    + 'S.browser_fallback_url=' + encodeURIComponent(WEB) + ';end';

  var ua = navigator.userAgent || '';
  var isIPadOS = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
  var isIOS = /iPhone|iPad|iPod/i.test(ua) || isIPadOS;
  var isHarmonyNext = /OpenHarmony|ArkWeb/i.test(ua) && !/Android/i.test(ua);
  var isAndroid = /Android/i.test(ua) && !isHarmonyNext;
  var isChromium = /Chrome\/\d+/i.test(ua) && !/Firefox\//i.test(ua);
  var isInApp = /MicroMessenger|QQ\/|Weibo|DingTalk|AlipayClient|aweme|BytedanceWebview|baiduboxapp/i.test(ua);
  var isMobile = isIOS || isAndroid || isHarmonyNext || /Mobile|HarmonyOS/i.test(ua);

  function all() {
    return Array.prototype.slice.call(document.querySelectorAll('a[data-bili-home]'));
  }

  /* 手机端去掉 target：iOS 的 Universal Link 只在「点击链接同页跳转」时生效 */
  function stripTarget() {
    if (!isMobile) return;
    all().forEach(function (a) { a.removeAttribute('target'); });
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', stripTarget);
  } else {
    stripTarget();
  }
  /* 交流区联系方式卡片是接口回来后才渲染的，新插进来的链接也要去掉 target */
  if (isMobile && window.MutationObserver && document.documentElement) {
    new MutationObserver(stripTarget).observe(document.documentElement, { childList: true, subtree: true });
  }

  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[data-bili-home]') : null;
    if (!a) return;
    if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!isMobile) return; /* 桌面：交给浏览器，新标签打开网页版 */

    var href = a.getAttribute('href') || WEB;

    /* Android + Chromium：唤起 App（没装由浏览器回落网页版） */
    if (isAndroid && isChromium && !isInApp) {
      e.preventDefault();
      window.location.href = INTENT;
      return;
    }

    /* iOS：保留原生 https 跳转，交给 Universal Link 决定进 App 还是留在网页版 */
    if (isIOS && !isInApp) return;

    /* 其余手机环境：同页打开网页版，不另开标签 */
    if (a.hasAttribute('target')) {
      e.preventDefault();
      window.location.href = href;
    }
  });
})();
