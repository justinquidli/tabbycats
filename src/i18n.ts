// TabbyCats in your language: Japanese or Korean when your browser prefers it, English otherwise.
// Nothing pops up and nothing changes for anyone else; About has a switch. Words are looked up by their
// English text, so anything not translated yet simply stays in English. "Casts" stays キャスト / 캐스트,
// as Farcaster's Japanese and Korean communities say it.
export type Locale = 'en' | 'ja' | 'ko';
const PICK = 'tabbycats:lang';

function detect(): Locale {
  try {
    const chosen = localStorage.getItem(PICK);
    if (chosen === 'en' || chosen === 'ja' || chosen === 'ko') return chosen;
  } catch {
    /* private mode */
  }
  for (const l of typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : []) {
    const base = String(l).toLowerCase().split('-')[0];
    if (base === 'ja' || base === 'ko') return base;
    if (base === 'en') return 'en';
  }
  return 'en';
}

export const locale: Locale = detect();
if (typeof document !== 'undefined') document.documentElement.lang = locale;

/** Pick a language (or 'auto' to follow the browser again); the page reloads in it */
export function setLocale(l: Locale | 'auto') {
  try {
    if (l === 'auto') localStorage.removeItem(PICK);
    else localStorage.setItem(PICK, l);
  } catch {
    /* private mode */
  }
  location.reload();
}
export const chosenLocale = (): Locale | 'auto' => {
  try {
    const c = localStorage.getItem(PICK);
    return c === 'en' || c === 'ja' || c === 'ko' ? c : 'auto';
  } catch {
    return 'auto';
  }
};

// Short time spans the way each language writes them: 3m · 3分 · 3분
const UNITS: Record<Locale, Record<'s' | 'm' | 'h' | 'd', string>> = {
  en: { s: 's', m: 'm', h: 'h', d: 'd' },
  ja: { s: '秒', m: '分', h: '時間', d: '日' },
  ko: { s: '초', m: '분', h: '시간', d: '일' },
};
export const span = (n: number, u: 's' | 'm' | 'h' | 'd') => `${n}${UNITS[locale][u]}`;

/** The text in the current language; {name}-style blanks are filled from `vars` */
export function t(en: string, vars?: Record<string, string | number>): string {
  const s = (locale === 'en' ? undefined : DICT[locale][en]) ?? en;
  return vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s;
}

type Dict = Record<string, string>;
const JA: Dict = {
  // Top bar
  '＋ Tab': '＋ タブ',
  '＋ Cast': '＋ キャスト',
  'Sign in': 'ログイン',
  '+ Sign in': '+ ログイン',
  About: 'このアプリについて',
  'Muted ({n})': 'ミュート ({n})',
  // Cast actions
  Reply: '返信',
  Recast: 'リキャスト',
  Recasted: 'リキャスト済み',
  Quote: '引用',
  Like: 'いいね',
  Liked: 'いいね済み',
  Treat: 'おやつ',
  'Recast or quote': 'リキャストか引用',
  '↳ replying to {who}': '↳ {who} への返信',
  you: 'あなた',
  'Play video': '動画を再生',
  'Playing in the bigger view': '大きな画面で再生中',
  'Watch bigger': '大きく見る',
  'Posted on {net}': '{net} に投稿',
  'Posted on {net} from {app}. Tap {app} for a tab of its casts.': '{app} から {net} に投稿。{app} をタップすると、そのアプリのキャストのタブが開きます。',
  // Tab header and feed
  'Move tab left': 'タブを左へ',
  'Move tab right': 'タブを右へ',
  'Edit tab': 'タブを編集',
  'Copy share link': '共有リンクをコピー',
  Live: 'リアルタイム',
  'Live · last new cast {ago} ago': 'リアルタイム · 最新のキャストは{ago}前',
  '↑ 1 new cast': '↑ 新しいキャスト 1 件',
  '↑ {n} new casts': '↑ 新しいキャスト {n} 件',
  '↑ Top': '↑ トップ',
  'Pouncing on the latest casts…': '最新のキャストに飛びかかり中…',
  "That's everything since you curled up here, plus the 30 minutes before.": 'ここに来てからのすべてと、その前の 30 分です。',
  '🐾 Paw-picked by': '🐾 選んだ人',
  '· 🔄 Synced': '· 🔄 同期中',
  '· Your copy': '· あなたのコピー',
  '📱 Casts posted from': '📱 投稿元',
  'Live. New casts posted from {name} show up here as they land.': 'リアルタイム表示中。{name} から投稿された新しいキャストが届きしだいここに表示されます。',
  // Tab settings
  Name: '名前',
  Icon: 'アイコン',
  'Type any emoji, or pick one:': '絵文字を入力するか、選んでください:',
  'Hide replies': '返信を隠す',
  Languages: '言語',
  'Only casts in the languages you picked. Tap again to remove one.': '選んだ言語のキャストだけを表示します。もう一度タップで外せます。',
  'Every language. Pick one or more to show only those.': 'すべての言語。選ぶとその言語だけを表示します。',
  'Show casts from': '表示するアプリ',
  'Tap an app to hide its casts in this tab.': 'アプリをタップすると、このタブでそのキャストを隠せます。',
  'Tap an app to hide or bring back its casts in this tab.': 'アプリをタップすると、このタブでそのキャストを隠したり戻したりできます。',
  Show: '表示',
  Combined: '両方',
  Remove: '削除',
  Done: '完了',
  // Create a new tab
  'Create a new tab': '新しいタブを作る',
  Discover: '見つける',
  Accounts: 'アカウント',
  Lists: 'リスト',
  Topics: 'トピック',
  'Straight from Tap': 'すべてのキャスト',
  'Every new cast from {what}, as it lands': '{what}の新しいキャストを届いたそばから',
  'both networks': '両方のネットワーク',
  'Farcaster apps': 'Farcaster アプリ',
  'Hypersnap apps': 'Hypersnap アプリ',
  Linkcast: 'Linkcast',
  "The day's top links, then new ones as they're shared": 'その日の人気リンク、そして新しく共有されたもの',
  Strays: '野良猫',
  'New faces each day, from accounts your follows like': 'フォロー中の人がいいねした新しい顔ぶれを毎日',
  Following: 'フォロー中',
  'Casts from the accounts you follow, newest first': 'フォロー中のアカウントのキャストを新しい順に',
  Favorites: 'お気に入り',
  "The 37 accounts you've liked most lately": '最近いちばんいいねした 37 アカウント',
  Notifications: '通知',
  'Replies, likes, quotes and follows on your casts': 'あなたのキャストへの返信・いいね・引用・フォロー',
  'New list': '新しいリスト',
  'Casts from accounts you pick, newest first': '選んだアカウントのキャストを新しい順に',
  'Shared list': '共有リスト',
  "Paste a list's link, from TabbyCats or any app": 'TabbyCats や他のアプリのリストのリンクを貼り付け',
  'Paste a list link': 'リストのリンクを貼り付け',
  Open: '開く',
  'Opening…': '開いています…',
  Keywords: 'キーワード',
  'Casts with words, #tags or $tickers you pick': '選んだ言葉・#タグ・$ティッカーを含むキャスト',
  Channel: 'チャンネル',
  'Everything posted in a channel, like /memes': '/memes のようなチャンネルの投稿すべて',
  Cats: '猫',
  'Every cast with cats, in words, emoji or photos': '言葉・絵文字・写真で猫が出てくるキャストすべて',
  'Already a tab': 'タブにあります',
  'made in {app}': '{app} で作成',
  '{n} accounts': '{n} アカウント',
  '{n} account': '{n} アカウント',
  '{n} words': '{n} 語',
  '{n} word': '{n} 語',
  // Client and shared-list windows
  'Every cast posted from {name}, live as it lands.': '{name} から投稿されたすべてのキャストを、届いたそばからリアルタイムで。',
  'No thanks': '結構です',
  'Add feed': '追加する',
  "It starts with what's been posted from {name} since you opened this page, plus the 30 minutes before.": 'このページを開いてからの {name} の投稿と、その前の 30 分から始まります。',
  'Already on your board: {name}': 'すでに追加済みです: {name}',
  'Added "{name}" 🐾': '「{name}」を追加しました 🐾',
  // Composer
  'Cast': 'キャスト',
  // Welcome
  'Welcome to TabbyCats': 'TabbyCats へようこそ',
  'Curate multiple feeds on Farcaster & Hypersnap as tabs in a single client, meow!': 'Farcaster と Hypersnap のフィードをタブにして、ひとつのクライアントでまとめて見よう。にゃー！',
  'Start with': '最初のタブ',
  'Start prowling': 'さっそく始める',
  'Add, remove and rearrange tabs any time. No herding required.': 'タブはいつでも追加・削除・並べ替えできます。',
  'News and updates: @tabbycats on': 'お知らせ: @tabbycats on',
  // Composer
  'Write your reply…': '返信を書く…',
  'Add your take…': 'ひとこと添える…',
  'What has your whiskers twitching?': 'ひげがピクッとしたことは？',
  'Sending…': '送信中…',
  'Uploading…': 'アップロード中…',
  // About
  Language: '言語',
  'Follow my browser': 'ブラウザに合わせる',
};

const KO: Dict = {
  '＋ Tab': '＋ 탭',
  '＋ Cast': '＋ 캐스트',
  'Sign in': '로그인',
  '+ Sign in': '+ 로그인',
  About: '소개',
  'Muted ({n})': '뮤트 ({n})',
  Reply: '답글',
  Recast: '리캐스트',
  Recasted: '리캐스트함',
  Quote: '인용',
  Like: '좋아요',
  Liked: '좋아요함',
  Treat: '간식',
  'Recast or quote': '리캐스트 또는 인용',
  '↳ replying to {who}': '↳ {who}에게 답글',
  you: '나',
  'Play video': '동영상 재생',
  'Playing in the bigger view': '큰 화면에서 재생 중',
  'Watch bigger': '크게 보기',
  'Posted on {net}': '{net}에 게시',
  'Posted on {net} from {app}. Tap {app} for a tab of its casts.': '{app}에서 {net}에 게시. {app}을(를) 누르면 그 앱의 캐스트 탭이 열려요.',
  'Move tab left': '탭을 왼쪽으로',
  'Move tab right': '탭을 오른쪽으로',
  'Edit tab': '탭 편집',
  'Copy share link': '공유 링크 복사',
  Live: '실시간',
  'Live · last new cast {ago} ago': '실시간 · 마지막 캐스트 {ago} 전',
  '↑ 1 new cast': '↑ 새 캐스트 1개',
  '↑ {n} new casts': '↑ 새 캐스트 {n}개',
  '↑ Top': '↑ 맨 위로',
  'Pouncing on the latest casts…': '최신 캐스트를 덮치는 중…',
  "That's everything since you curled up here, plus the 30 minutes before.": '여기 온 뒤의 전부와, 그 전 30분이에요.',
  '🐾 Paw-picked by': '🐾 고른 사람',
  '· 🔄 Synced': '· 🔄 동기화됨',
  '· Your copy': '· 내 사본',
  '📱 Casts posted from': '📱 게시한 앱',
  'Live. New casts posted from {name} show up here as they land.': '실시간 표시 중. {name}에서 올라온 새 캐스트가 도착하는 대로 여기에 보여요.',
  Name: '이름',
  Icon: '아이콘',
  'Type any emoji, or pick one:': '이모지를 입력하거나 고르세요:',
  'Hide replies': '답글 숨기기',
  Languages: '언어',
  'Only casts in the languages you picked. Tap again to remove one.': '고른 언어의 캐스트만 보여요. 다시 누르면 빠져요.',
  'Every language. Pick one or more to show only those.': '모든 언어. 하나 이상 고르면 그 언어만 보여요.',
  'Show casts from': '보여줄 앱',
  'Tap an app to hide its casts in this tab.': '앱을 누르면 이 탭에서 그 캐스트를 숨겨요.',
  'Tap an app to hide or bring back its casts in this tab.': '앱을 누르면 이 탭에서 그 캐스트를 숨기거나 다시 보여요.',
  Show: '보기',
  Combined: '모두',
  Remove: '삭제',
  Done: '완료',
  'Create a new tab': '새 탭 만들기',
  Discover: '둘러보기',
  Accounts: '계정',
  Lists: '리스트',
  Topics: '주제',
  'Straight from Tap': '모든 캐스트',
  'Every new cast from {what}, as it lands': '{what}의 새 캐스트를 도착하는 대로',
  'both networks': '두 네트워크',
  'Farcaster apps': 'Farcaster 앱',
  'Hypersnap apps': 'Hypersnap 앱',
  Linkcast: 'Linkcast',
  "The day's top links, then new ones as they're shared": '오늘의 인기 링크, 그리고 새로 공유되는 링크',
  Strays: '길냥이',
  'New faces each day, from accounts your follows like': '팔로우하는 사람들이 좋아한 새 얼굴을 매일',
  Following: '팔로잉',
  'Casts from the accounts you follow, newest first': '팔로우하는 계정의 캐스트를 최신순으로',
  Favorites: '즐겨찾기',
  "The 37 accounts you've liked most lately": '최근 가장 많이 좋아요한 37개 계정',
  Notifications: '알림',
  'Replies, likes, quotes and follows on your casts': '내 캐스트에 온 답글·좋아요·인용·팔로우',
  'New list': '새 리스트',
  'Casts from accounts you pick, newest first': '고른 계정의 캐스트를 최신순으로',
  'Shared list': '공유 리스트',
  "Paste a list's link, from TabbyCats or any app": 'TabbyCats나 다른 앱의 리스트 링크 붙여넣기',
  'Paste a list link': '리스트 링크 붙여넣기',
  Open: '열기',
  'Opening…': '여는 중…',
  Keywords: '키워드',
  'Casts with words, #tags or $tickers you pick': '고른 단어·#태그·$티커가 들어간 캐스트',
  Channel: '채널',
  'Everything posted in a channel, like /memes': '/memes 같은 채널에 올라온 모든 것',
  Cats: '고양이',
  'Every cast with cats, in words, emoji or photos': '글·이모지·사진에 고양이가 나오는 모든 캐스트',
  'Already a tab': '이미 탭에 있음',
  'made in {app}': '{app}에서 만듦',
  '{n} accounts': '계정 {n}개',
  '{n} account': '계정 {n}개',
  '{n} words': '단어 {n}개',
  '{n} word': '단어 {n}개',
  'Every cast posted from {name}, live as it lands.': '{name}에서 올라온 모든 캐스트를 도착하는 대로 실시간으로.',
  'No thanks': '괜찮아요',
  'Add feed': '추가하기',
  "It starts with what's been posted from {name} since you opened this page, plus the 30 minutes before.": '이 페이지를 연 뒤 {name}에서 올라온 것과, 그 전 30분부터 시작해요.',
  'Already on your board: {name}': '이미 추가돼 있어요: {name}',
  'Added "{name}" 🐾': '"{name}" 추가함 🐾',
  Cast: '캐스트',
  'Welcome to TabbyCats': 'TabbyCats에 오신 걸 환영해요',
  'Curate multiple feeds on Farcaster & Hypersnap as tabs in a single client, meow!': 'Farcaster와 Hypersnap 피드를 탭으로 모아 하나의 클라이언트에서, 야옹!',
  'Start with': '시작할 탭',
  'Start prowling': '시작하기',
  'Add, remove and rearrange tabs any time. No herding required.': '탭은 언제든 추가·삭제·정렬할 수 있어요.',
  'News and updates: @tabbycats on': '소식: @tabbycats on',
  'Write your reply…': '답글 쓰기…',
  'Add your take…': '한마디 덧붙이기…',
  'What has your whiskers twitching?': '수염이 씰룩이는 일이 있나요?',
  'Sending…': '보내는 중…',
  'Uploading…': '올리는 중…',
  Language: '언어',
  'Follow my browser': '브라우저 설정 따르기',
};

const DICT: Record<Exclude<Locale, 'en'>, Dict> = { ja: JA, ko: KO };
