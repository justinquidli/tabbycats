// tabbycats.party/approve#<token>: the desktop sign-in QR lands here, so any phone scanner can open it
// (some Android scanners won't hand a farcaster:// link to the app). The token stays after the #, which
// browsers never send to a server. This page only ever opens Farcaster's sign-in approval for that token.
(function () {
  var token = decodeURIComponent(location.hash.slice(1));
  var ok = /^[A-Za-z0-9_-]{8,200}$/.test(token);
  var lang = (navigator.language || 'en').slice(0, 2);
  var T = {
    ja: {
      title: 'Farcaster で TabbyCats を承認',
      lead: 'パソコンでのログインを完了するには、Farcaster アプリで TabbyCats を承認してください。',
      open: 'Farcaster を開く',
      hint: 'TabbyCats はあなたとしてキャストできる鍵を受け取ります。アカウントや資金を動かすことはできません。',
      expired: 'このログインリンクは不完全か、期限切れです。パソコンでもう一度ログインを始めて、新しいコードを読み取ってください。',
    },
    ko: {
      title: 'Farcaster에서 TabbyCats 승인하기',
      lead: '컴퓨터에서 로그인을 마치려면 Farcaster 앱에서 TabbyCats를 승인해 주세요.',
      open: 'Farcaster 열기',
      hint: 'TabbyCats는 나로서 캐스트할 수 있는 키를 받아요. 계정이나 자금을 옮길 수는 없어요.',
      expired: '이 로그인 링크는 불완전하거나 만료됐어요. 컴퓨터에서 로그인을 다시 시작하고 새 코드를 스캔해 주세요.',
    },
  }[lang];
  if (T) {
    document.documentElement.lang = lang;
    document.title = T.title;
    for (var id in T) {
      var el = document.getElementById(id);
      if (el) el.textContent = T[id];
    }
  }
  document.getElementById(ok ? 'ok' : 'bad').hidden = false;
  if (!ok) return;
  var link = 'farcaster://signed-key-request?token=' + encodeURIComponent(token);
  document.getElementById('open').href = link;
  // Try once on arrival too (many phones allow it); the button is there when they don't
  setTimeout(function () {
    location.href = link;
  }, 300);
})();
