/**
 * Silent Director v1.3.4 — SillyTavern Port (index.js)
 * Ported from Lumiverse Spindle v1.3.4 (semi-transparent AMOLED black, clean v1.2.8 base).
 *
 * - Single-file client extension: zero IPC lag, zero backend restarts, instant chat Rescan.
 * - Uses SillyTavern's native `generate_interceptor` + `setExtensionPrompt` (IN_CHAT depth 1, SYSTEM role).
 * - Uses native `ctx.name1` ({user}), `ctx.name2` ({char}), active character card aliases, and group members
 *   for accurate NPC exclusion, plus full v1.3.4 dialogue-tag/header/action-beat scanning.
 * - Persists all state in `extensionSettings.silent_director` via `saveSettingsDebounced()`.
 * - Lives cleanly in ST's top bar (`#top-settings-holder`) with a compact drawer card in Extensions settings.
 */

const EXT_KEY = 'silent_director';
const EXT_VERSION = '1.3.4';
const PROMPT_TYPE_IN_CHAT = 1;
const PROMPT_ROLE_SYSTEM = 0;

// ---------- Shared Data & Engine Constants (from Silent Director v1.3.4) ----------
const DIALS = [
  // Living-World Dials (4)
  {
    id: 'npc_to_char',
    label: 'NPC -> Char',
    group: 'world',
    instruction:
      'Bring in a nearby NPC (familiar friend, regular, coworker, or fitting staff member) who speaks directly TO {{char}}—not solely {{user}}—with a distinct cadence, one crisp spoken line, and their own agenda, then lets the moment move on.',
  },
  {
    id: 'overheard_crowd',
    label: 'Overheard Crowd',
    group: 'world',
    instruction:
      'Avoid vague summaries like "quiet murmurs" or "background chatter." Render 1-2 concrete overheard spoken fragments from distinct passersby or nearby people with short visual or sound tags. Keep them passing texture unless {{char}} or {{user}} engages.',
  },
  {
    id: 'push_outside',
    label: 'Push Outside / Plan',
    group: 'world',
    instruction:
      'Give {{char}} an unprompted, personality-true urge to shift momentum—suggesting stepping outside, grabbing coffee or food, heading to another spot, or changing rooms. Frame it as an offer or small motion without railroading {{user}}.',
  },
  {
    id: 'offscreen_ping',
    label: 'Off-Screen Ping',
    group: 'world',
    instruction:
      'Include one crisp sign that life moves on off-screen: a buzzing phone with a short quoted text preview, a missed call, a reminder, or someone knocking/calling from outside—preferably from someone {{char}} knows—and let {{char}} react naturally.',
  },

  // Existing Pacing & Tone Dials (6)
  {
    id: 'slow_down',
    label: 'Slow Down / Linger',
    group: 'pacing',
    instruction:
      'Slow the pacing down. Linger on sensory details, micro-expressions, silence, and emotional subtext rather than rushing the scene forward.',
  },
  {
    id: 'raise_tension',
    label: 'Raise Tension',
    group: 'pacing',
    instruction:
      'Heighten the dramatic or emotional tension. Sharpen the stakes, undercurrents, proximity, or unspoken friction without breaking character.',
  },
  {
    id: 'more_dialogue',
    label: 'More Dialogue',
    group: 'pacing',
    instruction:
      'Prioritize spoken dialogue, natural back-and-forth, and character-driven banter over long blocks of internal narration.',
  },
  {
    id: 'obstacle',
    label: 'Introduce an Obstacle',
    group: 'pacing',
    instruction:
      'Introduce a small, organic complication, interruption, or unexpected hitch that forces the characters to react or adapt.',
  },
  {
    id: 'holds_back',
    label: 'Character Holds Back',
    group: 'pacing',
    instruction:
      'Have the character show restraint, guardedness, or deflection—keeping their deeper feelings or true intent partially concealed beneath the surface.',
  },
  {
    id: 'soften_tone',
    label: 'Soften Tone',
    group: 'pacing',
    instruction:
      'Soften the emotional atmosphere slightly. Allow a brief crack in the armor, quiet warmth, or understated vulnerability.',
  },
];

const DIAL_MAP = new Map(DIALS.map((d) => [d.id, d]));
const WORLD_DIAL_IDS = new Set(DIALS.filter((d) => d.group === 'world').map((d) => d.id));

const VALID_PULSE_KINDS = ['voices', 'contact', 'pivot', 'npc_char'];
const PULSE_LABELS = {
  voices: 'Voices',
  contact: 'Text/Call',
  pivot: "Let's Go",
  npc_char: 'NPC Talk',
};

const SCENE_LABELS = {
  quiet: 'Bedroom · Hold',
  public: 'Public',
  transit: 'Transit',
  idle: 'Hangout',
  neutral: 'Neutral',
};

const GENERIC_USER_NAMES = new Set(['user','human','you','player','persona','anon','anonymous','me','self','assistant','system','bot','char','character','ai','narrator']);

const DEFAULT_ANTISLOP = {
  enabled: false,
  level: 'light',
  customBans: [],
};

const DEFAULT_LIVING_WORLD = {
  worldEnabled: true,
  autoPulse: true,
  intervalMode: 'auto', // 'auto' (dice pacing) | 'fixed' (every N replies)
  interval: 4,
  quietGuard: true,
  includeCast: true,
  autoDetectNpcs: true,
  castByChat: {},
  autoByChat: {},
  dismissedByChat: {},
  chatMeta: {},
};

const MAX_CHATS_STORED = 24;
const MAX_MANUAL_PER_CHAT = 12;
const MAX_AUTO_PER_CHAT = 8;

const QUIET_SCENE_RE =
  /\b(?:asleep|half-asleep|sleepy|falling asleep|go(?:ing)? (?:back )?to sleep|doz(?:e|ing|ed)|nap(?:ping)?|bedroom|under the (?:covers|blanket|sheets)|between the sheets|cuddle(?:s|d|ing)?|kiss(?:ed|es|ing)?|mak(?:e|ing) out|shower(?:ing)?|bath(?:room)?|undress(?:ed|ing)?|naked|shirtless|bare chest|straddle(?:d|s|ing)?|aftercare|intimate|lingerie|boxers|tangled|mattress|pillow|curtains? drawn|locked door|private room|in bed|into bed|on the bed|his bed|her bed|my bed)\b/gi;

const PUBLIC_SCENE_RE =
  /\b(?:crowd(?:s|ed)?|street(?:s)?|sidewalk|cafe|coffee shop|bar|pub|restaurant|diner|lobby|market|store|shop|mall|convenience|grocery|bakery|party|club|plaza|park|booth|campus|office|clinic|hospital|salon|gym|beach|queue|counter|table next to|waiter|waitress|barista|cashier|step(?:ped)? outside|walk(?:ed|ing)? outside)\b/gi;

const TRANSIT_SCENE_RE =
  /\b(?:bus|train|station|subway|taxi|cab|uber|car|backseat|passenger seat|driver|driving|highway|road|alley|elevator|hallway|corridor|walkway|crosswalk)\b/gi;

const IDLE_SCENE_RE =
  /\b(?:quiet|silence|silent|pause|paused|bored|sigh(?:ed|s|ing)?|couch|sofa|chair|desk|kitchen|living room|waiting|still|stare(?:d|s|ing)?|nothing to do|scrolling|tv)\b/gi;

const EXCLUDED_STOPWORDS = new Set([
  'the','and','but','for','nor','yet','with','from','into','onto','over','under','about','after','before','while','when','where','which','what',
  'whose','whom','then','than','that','this','these','those','they','them','their','there','here','were','was','are','been','being','have','has',
  'had','does','did','will','would','could','should','shall','must','may','might','can','just','only','even','still','also','very','much','more',
  'most','some','any','all','both','each','every','many','few','none','such','own','same','other','another','next','last','first','second','third',
  'once','twice','again','ever','never','always','often','sometimes','usually','really','quite','maybe','perhaps','probably','okay','yeah','yes','nope','nah','hey',
  'hello','sorry','please','thanks','thank','well','good','fine','great','nice','bad','cold','warm','hot','dark','light','soft','hard','quiet','loud',
  'late','early','long','short','tall','small','big','old','new','dead','alive','away','back','down','out','off','now','soon','later','today',
  'tonight','tomorrow','yesterday','morning','afternoon','evening','night','midnight','noon','rain','wind','snow','sun','moon','sky','time','life','love','hate','fear',
  'hope','pain','hurt','god','jesus','christ','damn','hell','lord','fuck','shit','bitch','bloody','mate','monday','tuesday','wednesday','thursday','friday','saturday',
  'sunday','january','february','march','april','june','july','august','september','october','november','december','his','her','him','she','you','your','yours','ours',
  'our','its','who','how','why','not','don','won','didn','isn','wasn','aren','weren','someone','somebody','anyone','anybody','everyone','everybody','nobody',
  'nothing','something','anything','everything','somewhere','anywhere','everywhere','nowhere','man','woman','guy','girl','boy','kid','child','baby','lady','gentleman','person','people',
  'stranger','passerby','crowd','friend','friends','coworker','neighbor','neighbour','regular','staff','boss','chief','sir','maam','miss','mrs','mr','ms','dr','doctor',
  'nurse','waiter','waitress','barista','server','bartender','cashier','clerk','receptionist','driver','officer','guard','soldier','agent','captain','sergeant','lieutenant','major','general','colonel',
  'commander','corporal','rookie','private','mom','mother','dad','father','sister','brother','aunt','uncle','cousin','grandma','grandpa','wife','husband','partner','roommate','door',
  'window','room','bed','bedroom','couch','sofa','chair','table','counter','booth','desk','kitchen','bath','bathroom','shower','floor','wall','ceiling','hall','hallway',
  'lobby','stairs','elevator','roof','rooftop','street','road','alley','sidewalk','park','cafe','coffee','bar','pub','club','diner','restaurant','shop','store','market',
  'mall','office','clinic','hospital','station','train','bus','subway','car','phone','screen','curtain','curtains','jacket','shirt','water','food','tea','beer','wine',
  'glass','mug','cup','bag','keys','watch','hand','hands','eyes','voice','smile','breath','head','heart','mind','face','body','shoulder','arm','arms',
  'leg','legs','hair','english','british','american','scottish','irish','welsh','russian','japanese','korean','chinese','indonesian','javanese','spanish','french','german','italian','london',
  'tokyo','jakarta','paris','york','chicago','manchester','moscow','seoul','outside','inside','downstairs','upstairs','beside','behind','across','around','through','without','between','against',
  'towards','toward','almost','already','enough','actually','finally','suddenly','slowly','quietly','softly','barely','nearly','instead','anyway','either','neither','whether','because','though',
  'although','until','unless','since','quickly','gently','heavily','lightly','firmly','hardly','merely','simply','easily','clearly','eventually','immediately','right','left','wait','look',
  'listen','stop','stay','come','take','give','make','keep','hold','let','put','run','walk','turn','move','pull','push','grab','drop','pick',
  'check','feel','felt','knew','know','mean','need','want','like','true','sure','home','work','sleep','wake','half','part','rest','whole','deep',
  'fast','slow','easy','full','open','shut','done','gone','lost','free','safe','calm','busy','lazy','crazy','weird','funny','angry','happy','tired',
  'awake','alone','ready','wrong','bye','honestly','seriously','literally','obviously','definitely','especially','apparently','unfortunately','thankfully','basically','technically','imagine','remember','forget','ignore',
  'trust','relax','breathe','careful','whatever','whoever','meanwhile','darling','babe','sweetheart','honey','dear','angel','princess','idiot','moron','bastard','asshole','jerk','fucker',
  'loser','coward','dude','bro','pal','buddy','mama','papa','lad','lass','lassie','fella','chap','bloke','custody','supply','security','hq','base','team',
  'squad','unit','house','chapter','scene','note','narration','summary','memory','context','location','date','weather','mood','status','attire','outfit','thought','thoughts','relationship',
  'pov','internal','monologue','reply','message','alert','notification','voicemail','email','update','report','warning','reminder','errand','frame','perimeter','vault','leave','pint','alright',
  'yep','cool','sweet','fair','real','welcome','aye','nay','ye','oi','oy','oye','uh','um','hmm','huh','oh','ah','gettin','getting',
  'fuckin','fucking','bullshit','arse','cunt','twat','piss','dick','line','sight','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen',
  'fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety','hundred','thousand','million','fourth','fifth','sixth',
  'seventh','eighth','ninth','tenth','white','black','red','blue','green','grey','gray','pale','yellow','pink','purple','orange','brown','silver','gold','golden',
  'blonde','blond','crimson','scarlet','violet','indigo','bright','dim','neon','transparent','clear','silence','shadow','shadows','breeze','music','traffic','fire','smoke','steam',
  'frost','fog','mist','dust','metal','wood','steel','stone','thunder','lightning','sunlight','moonlight','warmth','chill','heat','smell','scent','sound','sounds','noise',
  'footsteps','echo','echoes','tension','dread','panic','relief','guilt','anger','rage','grief','pride','shame','confusion','laughter','chuckle','breathing','heartbeat','pulse','blood',
  'sweat','tears','tear','shiver','tremble','weight','moment','moments','seconds','minute','minutes','hour','hours','days','week','weeks','month','months','year','years',
  'clock','doors','gate','lock','latch','windows','blinds','walls','corner','cushion','cushions','pillows','blanket','blankets','sheet','sheets','mattress','fridge','stove','oven',
  'kettle','remote','camera','engine','tires','headlights','siren','sirens','bell','alarm','buzzer','delivery','bodies','skin','muscle','muscles','gaze','stare','brow','brows',
  'eyebrow','eyebrows','mouth','lips','tongue','teeth','jaw','cheek','cheeks','neck','throat','shoulders','chest','ribs','stomach','waist','hip','hips','thigh','thighs',
  'knee','knees','ankle','ankles','foot','feet','sock','socks','shoe','shoes','boot','boots','sleeve','sleeves','coat','hoodie','sweater','pants','jeans','skirt',
  'dress','mask','hat','cap','glove','gloves','finger','fingers','thumb','thumbs','palm','palms','fist','fists','wrist','wrists','elbow','elbows','spine','brain',
  'feeling','feelings','words','word','sentence','tone','scowl','glare','sigh','groan','whisper','murmur','chatter','rumble','click','knock','bang','thud','crash','rustle',
  'patter','drizzle','downpour','splash','drip','cloud','clouds','horizon','city','town','balcony','patio','garden','yard','grass','tree','trees','leaf','leaves','branch',
  'branches','flower','flowers','bird','birds','dog','dogs','cat','cats','cow','horse','cars','truck','plane','boat','ship','helicopter','lift','bench','lamp',
  'lamps','candle','candles','flame','flames','spark','sparks','dirt','mud','sand','rock','rocks','wave','waves','tide','ocean','sea','lake','river','creek',
  'pool','tub','sink','faucet','laptop','keyboard','tablet','radio','headset','headphones','earbuds','bags','box','boxes','paper','papers','file','files','folder','book',
  'books','pen','pens','pencil','card','cards','coin','coins','bill','bills','money','cash','wallet','purse','strap','belt','zipper','button','buttons','mirror',
  'lens','ribbon','string','rope','chain','tape','paint','ink','chalk','oil','grease','salt','sugar','spice','garlic','chicken','rice','noodles','bread','cheese',
  'butter','milk','whiskey','vodka','gin','rum','soda','juice','soup','cake','pie','pizza','pasta','steak','egg','eggs','meat','fish','fruit','berry',
  'apple','lemon','lime','dinner','lunch','breakfast','snack','meal','drink','drinks','shot','sip','bite','step','steps','television','title','edit','lyric','lyrics',
  'overcast','cloudy','sunny','rainy','snowy','windy','humid','foggy','example','examples','sample','samples','placeholder','template','format','according','otherwise','however','therefore','besides',
  'during','within','others','several','doc','one','two','three','prompt','instruction','instructions',
]);

const HTML_SKIP_NAME_TAGS = new Set([
  'input','select','textarea','button','meta','link','a','img','script','style','svg',
  'iframe','param','form','map','object','embed','source','track','video','audio','canvas',
]);
const HTML_GENERIC_TAGS = new Set([
  'div','span','p','h1','h2','h3','h4','h5','h6','section','article','header','footer',
  'ul','ol','li','table','tr','td','th','br','hr','b','i','em','strong','u','s','small','sub','sup',
]);
const META_STRIP_RE = /<(script|style|svg|think|thinking|reasoning|analysis|scratchpad|ooc|infoboard|status_block|status|tracker|memory_block|summary_block|weather|clock|hud)\b[^>]*>[\s\S]*?<\/\1>/gi;
const ACTION_BEAT_VERB_RE = /^(?:had|was|were|sat|stood|ran|fell|felt|held|kept|left|lost|made|met|put|read|said|saw|set|shot|shut|sank|slid|stole|struck|swore|swept|swung|took|taught|threw|told|wept|woke|wore|won|wrote|bit|blew|broke|brought|built|burst|caught|chose|clung|came|crept|cut|dealt|dug|drew|drank|drove|ate|fought|found|fled|flung|flew|froze|gave|got|went|grew|hung|heard|hid|hit|hurt|knelt|knew|laid|led|lent|lit|paid|rode|rang|rose|shook|shone|slept|spoke|spent|spat|split|spread|sprang|stung|stank|strode|swam|tore|thought|understood|wound|let|began|bent|cast|cost|fed|meant|sent|shrank|slit|sped|sweated|wove|wrung|didn't|wasn't|couldn't|wouldn't|shouldn't|hasn't|hadn't|isn't|aren't|doesn't|don't|won't|can't|[a-z]{3,16}ed)\b/;


const NAME_PART_SRC = "(?:(?:Mac|Mc|O['’]|De|La|Van|Di)[A-Z][a-z]{1,14}|[A-Z][a-z]{2,14})";
const FULL_NAME_SRC = `${NAME_PART_SRC}(?:\\s+${NAME_PART_SRC})?`;
const NAME_PART_FULL_RE = new RegExp(`^${NAME_PART_SRC}$`);

const NON_POSS_FOLLOWERS = new Set([
  'a','an','the','not','been','got','going','gonna','gotta','just','already','still','never','always','all','too','so','very','quite','pretty','really','actually','only','even','also','now','here','there','back','out','off','up','down','in','on','at','to','for','from','with','about','over','under','fine','good','bad','dead','alive','gone','done','safe','busy','tired','awake','asleep','sure','right','wrong','okay','ready','late','early','cold','warm','hot','mad','angry','happy','sad','glad','sorry','crazy','weird','funny','quiet','loud','alone','better','worse','more','less','one','two','no','yes','my','your','his','her','its','our','their','this','that','these','those','what','who','why','how','where','when','which','like','probably','maybe','definitely','obviously','clearly','nearly','almost','barely','hardly','being','having','doing','making','taking','getting','coming','looking','sitting','standing','trying','waiting','leaving','talking','calling','texting','smiling','laughing','grinning','frowning','staring','watching','holding','turning','leaning','walking','running','pulling','pushing','checking','reading','sleeping',
]);

const TOPBAR_ICON_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="display:block;pointer-events:none;">' +
  '<line x1="4" y1="7" x2="20" y2="7"/><circle cx="9" cy="7" r="2.1" fill="currentColor" stroke="none"/>' +
  '<line x1="4" y1="12.5" x2="20" y2="12.5"/><circle cx="15" cy="12.5" r="2.1" fill="currentColor" stroke="none"/>' +
  '<line x1="4" y1="18" x2="20" y2="18"/><circle cx="11" cy="18" r="2.1" fill="currentColor" stroke="none"/>' +
  '</svg>';

const CLOSE_SVG =
  '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" style="display:block;pointer-events:none;">' +
  '<path d="M18 6 6 18M6 6l12 12"/>' +
  '</svg>';

const PLUS_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" style="display:block;pointer-events:none;">' +
  '<path d="M12 5v14M5 12h14"/>' +
  '</svg>';

const PULSE_META = [
  { id: 'voices', label: 'Voices', short: 'Voices', hint: 'overheard line' },
  { id: 'contact', label: 'Text/Call', short: 'Text/Call', hint: 'phone or errand' },
  { id: 'pivot', label: "Let's Go", short: "Let's Go", hint: 'pitch a plan' },
  { id: 'npc_char', label: 'NPC Talk', short: 'NPC Talk', hint: 'talks to {{char}}' },
];

const PULSE_NAME = {
  voices: 'Voices',
  contact: 'Text/Call',
  pivot: "Let's Go",
  npc_char: 'NPC Talk',
};

const SCENE_LABELS = {
  quiet: 'Bedroom · Hold',
  public: 'Public',
  transit: 'Transit',
  idle: 'Hangout',
  neutral: 'Neutral',
};

const WORLD_DIALS = [
  { id: 'npc_to_char', icon: '👥', label: 'NPC -> Char', desc: 'Speaks right to {{char}}' },
  { id: 'overheard_crowd', icon: '🗣️', label: 'Overheard Crowd', desc: 'Real snippets & tags' },
  { id: 'push_outside', icon: '🚪', label: 'Push Outside', desc: 'Pitches a move or spot' },
  { id: 'offscreen_ping', icon: '📱', label: 'Off-Screen Ping', desc: 'Text, call, or knock' },
];

const PACING_DIALS = [
  { id: 'slow_down', icon: '⏳', label: 'Slow Down', desc: 'Sensory & subtext' },
  { id: 'raise_tension', icon: '⚡', label: 'Raise Tension', desc: 'Sharper stakes' },
  { id: 'more_dialogue', icon: '💬', label: 'More Dialogue', desc: 'Spoken banter' },
  { id: 'obstacle', icon: '🚧', label: 'Obstacle', desc: 'Organic interruption' },
  { id: 'holds_back', icon: '🕯️', label: 'Holds Back', desc: 'Guarded & restrained' },
  { id: 'soften_tone', icon: '🌙', label: 'Soften Tone', desc: 'Quiet warmth' },
];

const QUICK_BAN_SUGGESTIONS = [
  'smell of ozone',
  'ministrations',
  'claimed her lips',
  'predatory',
  'breath hitched',
  'chuckles darkly',
];

const DEFAULT_LIVING_WORLD = {
  worldEnabled: true,
  autoPulse: true,
  intervalMode: 'auto',
  interval: 4,
  quietGuard: true,
  includeCast: true,
  autoDetectNpcs: true,
  cast: [],
  dismissedCount: 0,
  dismissedNames: [],
};

const DEFAULT_SCAN_STATUS = {
  lastScanAt: 0,
  msgCount: 0,
  foundCount: 0,
  charsCount: 0,
  mainChar: '',
  mainUser: '',
  excludedCount: 0,
  canRescan: false,
};

const DEFAULT_PULSE_STATUS = {
  turnCount: 0,
  intervalMode: 'auto',
  interval: 4,
  turnsLeft: 4,
  nextChancePct: 0,
  forcePulse: false,
  forcedKind: null,
  lastPulseKind: null,
  lastRollReason: '',
  lastSceneMode: 'neutral',
  heldByQuiet: false,
  dicePct: { voices: 25, contact: 25, pivot: 25, npc_char: 25 },
  diceHeld: false,
};

// ---------- State & Storage Helpers ----------
const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>'"]/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c
  ));

const SEC_KEY = 'sd_st_open_sections_v1';
const UI_KEY = 'sd_st_ui_prefs_v1';

function formatAgo(ts) {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const min = Math.round(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.round(min / 60)}h ago`;
}

function cleanChatId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  return s.slice(0, 120);
}

function pruneOldChats(lw, keepKey) {
  const keys = new Set([
    ...Object.keys(lw.castByChat || {}),
    ...Object.keys(lw.autoByChat || {}),
    ...Object.keys(lw.dismissedByChat || {}),
    ...Object.keys(lw.chatMeta || {}),
  ]);
  if (keys.size <= MAX_CHATS_STORED) return;

  const sorted = Array.from(keys)
    .filter((k) => k !== keepKey)
    .sort(
      (a, b) =>
        ((lw.chatMeta[a] && lw.chatMeta[a].updatedAt) || 0) -
        ((lw.chatMeta[b] && lw.chatMeta[b].updatedAt) || 0),
    );

  while (keys.size > MAX_CHATS_STORED && sorted.length) {
    const drop = sorted.shift();
    if ((lw.castByChat[drop] || []).length > 0) continue;
    delete lw.castByChat[drop];
    delete lw.autoByChat[drop];
    delete lw.dismissedByChat[drop];
    delete lw.chatMeta[drop];
    keys.delete(drop);
  }
}

function clampInterval(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 4;
  return Math.max(2, Math.min(8, n));
}

function normalizeCastEntry(item, fallbackSource) {
  if (!item || typeof item !== 'object') return null;
  const name = String(item.name || '').trim().slice(0, 28);
  if (!name) return null;
  const rawTie = String(item.tie || '').trim().slice(0, 120);
  const source = item.source === 'auto' ? 'auto' : fallbackSource || 'manual';
  // Upgrade legacy v1.2.2 auto entries where tie held `"auto · spoke in chat"` into cue field
  let cue = typeof item.cue === 'string' ? item.cue.trim().slice(0, 24) : '';
  let tie = rawTie;
  if (source === 'auto' && /^auto\s*·\s*/i.test(rawTie)) {
    if (!cue) cue = rawTie.replace(/^auto\s*·\s*/i, '').trim().slice(0, 24);
    tie = '';
  }
  const status =
    item.status === 'active' || item.status === 'offscreen' || item.status === 'muted'
      ? item.status
      : 'offscreen';
  return {
    id:
      typeof item.id === 'string' && item.id.trim()
        ? item.id.trim().slice(0, 56)
        : `${source === 'auto' ? 'auto' : 'npc'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    tie,
    cue,
    evidence: typeof item.evidence === 'string' ? item.evidence.trim().slice(0, 88) : '',
    hits: Number.isFinite(Number(item.hits)) ? Math.max(0, Math.round(Number(item.hits))) : 0,
    status,
    source,
    statusLocked: Boolean(item.statusLocked),
  };
}

function normalizeCastArray(input, fallbackSource, cap) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const raw of input) {
    const entry = normalizeCastEntry(raw, fallbackSource);
    if (!entry) continue;
    const low = entry.name.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(entry);
    if (out.length >= cap) break;
  }
  return out;
}

function normalizeMapOfCast(rawMap, fallbackSource, cap) {
  const out = {};
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return out;
  for (const [k, v] of Object.entries(rawMap)) {
    const ck = cleanChatId(k);
    if (!ck) continue;
    const arr = normalizeCastArray(v, fallbackSource, cap);
    if (arr.length) out[ck] = arr;
  }
  return out;
}

function normalizeDismissedMap(rawMap) {
  const out = {};
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return out;
  for (const [k, v] of Object.entries(rawMap)) {
    const ck = cleanChatId(k);
    if (!ck || !Array.isArray(v)) continue;
    const cleaned = Array.from(
      new Set(v.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)),
    ).slice(0, 60);
    if (cleaned.length) out[ck] = cleaned;
  }
  return out;
}

function normalizeChatMeta(rawMap) {
  const out = {};
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return out;
  for (const [k, v] of Object.entries(rawMap)) {
    const ck = cleanChatId(k);
    if (!ck || !v || typeof v !== 'object') continue;
    out[ck] = {
      label: String(v.label || '').trim().slice(0, 42),
      updatedAt: Number(v.updatedAt) || 0,
    };
  }
  return out;
}

function getCombinedCast(lw, chatKey) {
  const manual = Array.isArray(lw.castByChat[chatKey]) ? lw.castByChat[chatKey] : [];
  const manualNames = new Set(manual.map((m) => m.name.toLowerCase()));
  const dismissed = new Set(
    Array.isArray(lw.dismissedByChat[chatKey]) ? lw.dismissedByChat[chatKey] : [],
  );
  const auto = (Array.isArray(lw.autoByChat[chatKey]) ? lw.autoByChat[chatKey] : []).filter(
    (m) => !manualNames.has(m.name.toLowerCase()) && !dismissed.has(m.name.toLowerCase()),
  );
  return [...manual, ...auto];
}

function getStContext() {
  return globalThis.SillyTavern?.getContext?.() || null;
}

function getCurrentChatKey(ctx) {
  const c = ctx || getStContext();
  if (!c) return '';
  try {
    const cid = typeof c.getCurrentChatId === 'function' ? c.getCurrentChatId() : c.chatId;
    const clean = cleanChatId(cid);
    if (clean) return clean;
  } catch {}
  if (c.groupId) return cleanChatId(`group:${c.groupId}`);
  if (c.characterId !== undefined && c.characterId !== null && Array.isArray(c.characters)) {
    const ch = c.characters[Number(c.characterId)];
    if (ch && ch.name) return cleanChatId(`char:${ch.name}`);
  }
  return '';
}

function getCurrentChatLabel(ctx) {
  const c = ctx || getStContext();
  if (!c) return '';
  if (c.groupId && Array.isArray(c.groups)) {
    const grp = c.groups.find((g) => g && g.id === c.groupId);
    if (grp && grp.name) return String(grp.name).trim().slice(0, 42);
  }
  if (c.name2 && String(c.name2).trim()) return String(c.name2).trim().slice(0, 42);
  return '';
}

function extractMessageText(msg) {
  if (!msg) return '';
  if (typeof msg.mes === 'string') return msg.mes;
  const content = msg.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : part && typeof part.text === 'string' ? part.text : ''))
      .join(' ');
  }
  return '';
}

function normalizeStMessages(rawChat) {
  if (!Array.isArray(rawChat)) return [];
  const out = [];
  for (const m of rawChat) {
    if (!m || typeof m !== 'object') continue;
    // Skip ST hidden/system comment blocks (e.g. /sys, hidden summaries)
    if (m.is_system === true) continue;
    const text = extractMessageText(m);
    if (!text && !m.name) continue;
    const role = m.role
      ? String(m.role).toLowerCase()
      : m.is_user
        ? 'user'
        : 'assistant';
    out.push({
      role,
      name: m.name ? String(m.name).trim().slice(0, 48) : '',
      content: text,
    });
  }
  return out;
}

function detectSceneMode(messages) {
  if (!Array.isArray(messages) || messages.length === 0) return 'neutral';
  const nonSystem = messages.filter((m) => m && String(m.role || '').toLowerCase() !== 'system');
  const recentText = nonSystem.slice(-2).map(extractMessageText).join(' ');

  if (!recentText.trim()) return 'neutral';
  QUIET_SCENE_RE.lastIndex = 0;
  PUBLIC_SCENE_RE.lastIndex = 0;
  TRANSIT_SCENE_RE.lastIndex = 0;
  IDLE_SCENE_RE.lastIndex = 0;

  const quietHits = (recentText.match(QUIET_SCENE_RE) || []).length;
  const publicHits = (recentText.match(PUBLIC_SCENE_RE) || []).length;
  const transitHits = (recentText.match(TRANSIT_SCENE_RE) || []).length;
  const idleHits = (recentText.match(IDLE_SCENE_RE) || []).length;

  if (quietHits > 0 && quietHits >= publicHits) return 'quiet';
  if (publicHits > 0 && publicHits >= transitHits) return 'public';
  if (transitHits > 0) return 'transit';
  if (idleHits > 0) return 'idle';
  return 'neutral';
}

function addNameTokens(targetSet, raw) {
  if (!raw) return;
  const s = String(raw);
  const tokens = s.match(/[A-Za-z]{2,20}/g) || [];
  for (const t of tokens) {
    const low = t.toLowerCase();
    if (!GENERIC_USER_NAMES.has(low) && !EXCLUDED_STOPWORDS.has(low)) {
      targetSet.add(low);
    }
  }
}

function collectBotSpeakerStats(messages) {
  const counts = new Map();
  const botTokens = new Set();
  const reHdrCount = /^[\s—–―\-=_*•✦✧◆◇▪▸►|¦\/\[\]#()·:▁▂▃▄▅▆▇█▏▎▍▌▋▊▉░▒▓│┃┆┇┊┋║]{0,24}([A-Z][a-z]{1,14}(?:\s+[A-Z][a-z]{1,14})?)[\s—–―\-=_*•✦✧◆◇▪▸►|¦\/\[\]#()·:▁▂▃▄▅▆▇█▏▎▍▌▋▊▉░▒▓│┃┆┇┊┋║]{0,28}$/;
  const reSpkAttr = /\b(?:speaker|character|char)\s*=\s*["']([^"'<>]{2,42})["']/i;
  for (const m of messages) {
    if (!m) continue;
    const role = String(m.role || '').toLowerCase();
    if (role === 'system' || role === 'user') continue;
    if (m.name && String(m.name).trim()) {
      const k = String(m.name).trim();
      counts.set(k, (counts.get(k) || 0) + 3);
      addNameTokens(botTokens, k);
    }
    const raw = stripMetaBlocks(extractMessageText(m));
    const attrM = raw.match(reSpkAttr);
    if (attrM) {
      const k = cleanAttrSpeaker(attrM[1]);
      if (k && k.toLowerCase() !== 'example text') {
        counts.set(k, (counts.get(k) || 0) + 2);
        addNameTokens(botTokens, k);
      }
    }
    const lines = stripToScanLines(raw).split(/\n+/);
    for (const ln of lines) {
      const t = ln.trim();
      if (!t || t.length > 68) continue;
      const hm = t.match(reHdrCount);
      if (hm && t !== hm[1]) {
        const k = hm[1].trim();
        if (k.toLowerCase() !== 'example text') {
          counts.set(k, (counts.get(k) || 0) + 2);
          addNameTokens(botTokens, k);
        }
      }
      const cm = t.match(/^([A-Z][a-z]{1,14}(?:\s+[A-Z][a-z]{1,14})?)\s*:\s*\S/);
      if (cm) {
        const k = cm[1].trim();
        if (k.toLowerCase() !== 'example text') {
          counts.set(k, (counts.get(k) || 0) + 1);
          addNameTokens(botTokens, k);
        }
      }
    }
  }
  let best = '';
  let bestN = 0;
  for (const [k, n] of counts.entries()) {
    if (n > bestN) { best = k; bestN = n; }
  }
  return { bestBotHeader: best, botTokens };
}

function extractAnchoredAliases(text, targetSet, anchorTokens) {
  if (!text || !anchorTokens.size) return;
  // Matches `Simon "Ghost" Riley`, `Simon 'Ghost' Riley`, `Simon (“Ghost”) Riley`
  const reQuotedBetween = /\b([A-Z][a-z]{1,16})\s+["“'‘(]+\s*([A-Z][A-Za-z]{2,16})\s*["”'’)]+\s+([A-Z][a-z]{1,16})\b/g;
  for (const m of text.matchAll(reQuotedBetween)) {
    const first = m[1].toLowerCase();
    const nick = m[2].toLowerCase();
    const last = m[3].toLowerCase();
    if (anchorTokens.has(first) || anchorTokens.has(last)) {
      if (!EXCLUDED_STOPWORDS.has(nick) && !GENERIC_USER_NAMES.has(nick)) targetSet.add(nick);
    }
  }
  // Matches case-sensitive `Callsign: Ghost`, `- **Alias:** "Ghost"`, `AKA: Ghost` when anchor is in the block
  let hasAnchor = false;
  const lowTxt = text.toLowerCase();
  for (const tok of anchorTokens) {
    if (tok.length >= 3 && lowTxt.includes(tok)) { hasAnchor = true; break; }
  }
  if (!hasAnchor) return;
  const reCallsignLine = /^[ \t]*(?:[-*•]\s*)?\*{0,2}(?:[Cc]all\s*[Ss]ign|[Cc]ode\s*[Nn]ame|[Nn]ick\s*[Nn]ame|[Aa]lias(?:es)?|[Aa]\.?[Kk]\.?[Aa]\.?|[Gg]oes [Bb]y|[Kk]nown [Aa]s)\*{0,2}\s*[:=\-]\s*\*{0,2}\s*["“'‘]?([A-Z][A-Za-z]{2,18})["”'’]?/gm;
  for (const m of text.matchAll(reCallsignLine)) {
    const tok = (m[1] || '').toLowerCase();
    if (tok && !EXCLUDED_STOPWORDS.has(tok) && !GENERIC_USER_NAMES.has(tok)) targetSet.add(tok);
  }
}

function cleanIdentityValue(raw) {
  return String(raw || '')
    .replace(/\*+/g, '')
    .replace(/\{\{(?:user|char)\}\}/gi, '')
    .replace(/\((?:user|persona|char|character|player)\)/gi, '')
    .replace(/^\s*["“'‘]|["”'’]\s*$/g, '')
    .trim();
}

function detectIdentitiesAndExcluded(messages, context) {
  const excluded = new Set();
  let mainChar = '';
  let mainUser = '';

  if (context && typeof context === 'object') {
    const cName =
      context.characterName ||
      context.charName ||
      context.char_name ||
      (context.character && context.character.name) ||
      (context.characterCard && context.characterCard.name);
    if (cName && String(cName).trim()) {
      mainChar = String(cName).trim().slice(0, 48);
      addNameTokens(excluded, mainChar);
    }
    const uName =
      context.userName ||
      context.user_name ||
      (context.user && context.user.name) ||
      context.personaName ||
      context.persona_name ||
      (context.persona && context.persona.name) ||
      (context.userPersona && context.userPersona.name) ||
      context.playerName;
    if (uName && String(uName).trim() && !GENERIC_USER_NAMES.has(String(uName).trim().toLowerCase())) {
      mainUser = String(uName).trim().slice(0, 48);
      addNameTokens(excluded, mainUser);
    }
  }

  const msgs = Array.isArray(messages) ? messages : [];
  const { bestBotHeader, botTokens } = collectBotSpeakerStats(msgs);

  // Scan ALL system messages (up to 12 × 12k chars) for explicit wrapper tags & scoped user/char headers
  const sysMsgs = msgs
    .filter((m) => m && String(m.role || '').toLowerCase() === 'system')
    .slice(0, 12);
  const reWrapper = /<(persona|user_persona|user_profile|user_info|about_user|user|character|char_profile|character_card|char)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  const reBlockName = /^[ \t]*(?:[-*•]\s*)?\*{0,2}(?:full\s*name|name|persona)\*{0,2}\s*:\s*\*{0,2}\s*([^\n]{1,64})$/gim;
  const reCardBlock = /^[ \t]*\*{0,2}character\s+(?:card|profile|sheet|info)\*{0,2}\s*:?/im;
  const reUserHeader = /^[ \t]*(?:\[)?(?:[-*•]\s*)?\*{0,2}(?:user\s*persona|user\s*name|persona\s*name|player\s*name|persona|user)\*{0,2}\s*[:=]\s*\*{0,2}\s*([^\]\n]{1,64})\]?$/gim;
  const reCharHeader = /^[ \t]*(?:\[)?(?:[-*•]\s*)?\*{0,2}(?:character(?:\s*name)?|main\s*character)\*{0,2}\s*[:=]\s*\*{0,2}\s*([^\]\n]{1,64})\]?$/gim;
  const reUserInline = /(?:[Uu]ser(?:['’]s)?\s+name\s+is|[Uu]ser\s+is\s+named|[Pp]ersona(?:['’]s)?\s+name\s+is|[Tt]he\s+user\s+is|[Pp]layer(?:['’]s)?\s+name\s+is|\{\{user\}\}\s*(?:is|=|:))\s+["“'‘]?([A-Z][A-Za-z]{1,20}(?:\s+[A-Z][A-Za-z]{1,20})?)["”'’]?/g;
  const reYouAre = /\b(?:You are|Roleplay as|Playing as)\s+([A-Z][A-Za-z"'\s-]{1,42}?)(?:,|\.|\n|—|–|\s+a\s+|\s+an\s+|\s+the\s+)/;

  for (const sm of sysMsgs) {
    const sysText = extractMessageText(sm).slice(0, 12000);
    if (!sysText) continue;

    reWrapper.lastIndex = 0;
    for (const wm of sysText.matchAll(reWrapper)) {
      const tag = (wm[1] || '').toLowerCase();
      const body = (wm[2] || '').slice(0, 4000);
      const isUserTag =
        tag === 'persona' ||
        tag === 'user_persona' ||
        tag === 'user_profile' ||
        tag === 'user_info' ||
        tag === 'about_user' ||
        tag === 'user';
      reBlockName.lastIndex = 0;
      const nm = reBlockName.exec(body);
      if (nm) {
        const cleanVal = cleanIdentityValue(nm[1]);
        if (cleanVal && !GENERIC_USER_NAMES.has(cleanVal.toLowerCase())) {
          addNameTokens(excluded, cleanVal);
          if (isUserTag) {
            if (!mainUser) mainUser = cleanVal.slice(0, 48);
          } else if (!mainChar) {
            mainChar = cleanVal.slice(0, 48);
          }
        }
      }
      // Also catch inline `Rei is a ...` inside a short <persona> tag body
      if (isUserTag && !mainUser) {
        const firstWordM = body.trim().match(/^([A-Z][a-z]{1,18}(?:\s+[A-Z][a-z]{1,18})?)\s+(?:is|are|has|was)\b/);
        if (firstWordM) {
          const cleanVal = cleanIdentityValue(firstWordM[1]);
          if (cleanVal && !GENERIC_USER_NAMES.has(cleanVal.toLowerCase()) && !EXCLUDED_STOPWORDS.has(cleanVal.toLowerCase())) {
            addNameTokens(excluded, cleanVal);
            mainUser = cleanVal.slice(0, 48);
          }
        }
      }
    }

    if (reCardBlock.test(sysText)) {
      reBlockName.lastIndex = 0;
      const cm = reBlockName.exec(sysText);
      if (cm) {
        const cleanVal = cleanIdentityValue(cm[1]);
        addNameTokens(excluded, cleanVal);
        if (!mainChar && cleanVal) mainChar = cleanVal.slice(0, 48);
      }
    }

    reUserHeader.lastIndex = 0;
    for (const um of sysText.matchAll(reUserHeader)) {
      const cleanVal = cleanIdentityValue(um[1]);
      if (!cleanVal || GENERIC_USER_NAMES.has(cleanVal.toLowerCase())) continue;
      // Ignore prose sentences after `User:` (e.g. "User: always respond in third person")
      if (cleanVal.split(/\s+/).length > 3) continue;
      if (!/^[A-Z]/.test(cleanVal)) continue;
      addNameTokens(excluded, cleanVal);
      if (!mainUser) mainUser = cleanVal.slice(0, 48);
    }

    reUserInline.lastIndex = 0;
    for (const uim of sysText.matchAll(reUserInline)) {
      const cleanVal = cleanIdentityValue(uim[1]);
      if (!cleanVal || GENERIC_USER_NAMES.has(cleanVal.toLowerCase()) || EXCLUDED_STOPWORDS.has(cleanVal.toLowerCase())) continue;
      addNameTokens(excluded, cleanVal);
      if (!mainUser) mainUser = cleanVal.slice(0, 48);
    }

    reCharHeader.lastIndex = 0;
    for (const chm of sysText.matchAll(reCharHeader)) {
      const cleanVal = cleanIdentityValue(chm[1]);
      if (!cleanVal || GENERIC_USER_NAMES.has(cleanVal.toLowerCase()) || cleanVal.split(/\s+/).length > 3) continue;
      if (!/^[A-Z]/.test(cleanVal)) continue;
      addNameTokens(excluded, cleanVal);
      if (!mainChar) mainChar = cleanVal.slice(0, 48);
    }

    const ym = sysText.match(reYouAre);
    if (ym) {
      const cleanVal = cleanIdentityValue(ym[1]);
      if (cleanVal && !GENERIC_USER_NAMES.has(cleanVal.toLowerCase()) && !/^creative\b/i.test(cleanVal)) {
        addNameTokens(excluded, cleanVal);
        if (!mainChar && cleanVal.split(/\s+/).length <= 3) mainChar = cleanVal.slice(0, 48);
      }
    }
  }

  // Fallback mainChar from dominant assistant/bot speaker headers
  if (!mainChar && bestBotHeader) {
    mainChar = bestBotHeader;
  }
  if (mainChar) addNameTokens(excluded, mainChar);

  // Extract anchored aliases / callsigns (e.g. `Simon "Ghost" Riley`, `Callsign: Ghost`)
  const charAnchor = new Set();
  if (mainChar) addNameTokens(charAnchor, mainChar);
  for (const sm of sysMsgs) {
    extractAnchoredAliases(extractMessageText(sm).slice(0, 12000), excluded, charAnchor);
  }
  if (charAnchor.size) {
    const recentNonSys = msgs.filter((m) => m && String(m.role || '').toLowerCase() !== 'system').slice(-10);
    for (const m of recentNonSys) {
      extractAnchoredAliases(extractMessageText(m).slice(0, 3000), excluded, charAnchor);
    }
  }

  // Explicit `role === 'user'` metadata (`msg.name`, XML speaker attrs, `Name:` headers) ALWAYS identify {{user}}
  // Dialogue-tag heuristic (`"..." Rei said`) runs ONLY if explicit sources didn't already find {{user}},
  // so NPCs mentioned in user messages are never misclassified as {{user}}!
  const reUserSaidBefore = /["”][^"”]{1,180}["”]\s*,?\s*([A-Z][a-z]{2,14})\s+(?:said|asked|replied|muttered|whispered|laughed|chuckled|smirked|scoffed|teased|added|called|yelled|shouted|sighed|hummed|grinned|snapped|breathed|answered|chimed)\b/g;
  const reUserSaidAfter = /["”][^"”]{1,180}["”]\s*,?\s*(?:said|asked|replied|muttered|whispered|laughed|chuckled|smirked|scoffed|teased|added|called|yelled|shouted|sighed|hummed|grinned|snapped)\s+([A-Z][a-z]{2,14})\b/g;
  const reUserHdr = /^([A-Z][a-z]{2,14}(?:\s+[A-Z][a-z]{2,14})?)\s*:\s*\S/gm;
  const reUserSpkAttr = /\b(?:speaker|character|char)\s*=\s*["']([^"'<>]{2,36})["']/gi;

  for (const m of msgs) {
    if (!m || String(m.role || '').toLowerCase() !== 'user') continue;
    if (m.name && String(m.name).trim()) {
      const nm = String(m.name).trim();
      if (!GENERIC_USER_NAMES.has(nm.toLowerCase()) && !botTokens.has(nm.toLowerCase())) {
        addNameTokens(excluded, nm);
        if (!mainUser) mainUser = nm.slice(0, 48);
      }
    }
    const uTxt = stripMetaBlocks(extractMessageText(m));
    if (!uTxt) continue;
    reUserSpkAttr.lastIndex = 0;
    for (const am of uTxt.matchAll(reUserSpkAttr)) {
      const cand = cleanAttrSpeaker(am[1]);
      if (cand && !botTokens.has(cand.toLowerCase()) && !GENERIC_USER_NAMES.has(cand.toLowerCase())) {
        addNameTokens(excluded, cand);
        if (!mainUser) mainUser = cand.slice(0, 48);
      }
    }
    const uLines = stripToScanLines(uTxt);
    reUserHdr.lastIndex = 0;
    for (const hm of uLines.matchAll(reUserHdr)) {
      const cand = hm[1].trim();
      const low = cand.toLowerCase();
      if (!EXCLUDED_STOPWORDS.has(low) && !botTokens.has(low) && !GENERIC_USER_NAMES.has(low) && low !== 'example text') {
        addNameTokens(excluded, cand);
        if (!mainUser) mainUser = cand.slice(0, 48);
      }
    }
  }

  // Fallback dialogue-tag heuristic on `role === 'user'` messages ONLY when mainUser is still blank
  if (!mainUser) {
    const userVerbCounts = new Map();
    for (const m of msgs) {
      if (!m || String(m.role || '').toLowerCase() !== 'user') continue;
      const uLines = stripToScanLines(stripMetaBlocks(extractMessageText(m)));
      if (!uLines) continue;
      reUserSaidBefore.lastIndex = 0;
      for (const sm of uLines.matchAll(reUserSaidBefore)) {
        const cand = sm[1];
        const low = cand.toLowerCase();
        if (!EXCLUDED_STOPWORDS.has(low) && !botTokens.has(low) && !GENERIC_USER_NAMES.has(low)) {
          userVerbCounts.set(cand, (userVerbCounts.get(cand) || 0) + 1);
        }
      }
      reUserSaidAfter.lastIndex = 0;
      for (const sm2 of uLines.matchAll(reUserSaidAfter)) {
        const cand = sm2[1];
        const low = cand.toLowerCase();
        if (!EXCLUDED_STOPWORDS.has(low) && !botTokens.has(low) && !GENERIC_USER_NAMES.has(low)) {
          userVerbCounts.set(cand, (userVerbCounts.get(cand) || 0) + 1);
        }
      }
    }
    let bestUser = '';
    let bestCount = 0;
    for (const [nm, cnt] of userVerbCounts.entries()) {
      if (cnt > bestCount) { bestUser = nm; bestCount = cnt; }
    }
    if (bestUser) {
      mainUser = bestUser;
      addNameTokens(excluded, bestUser);
    }
  }

  // Also grab {{user}} aliases anchored to mainUser
  if (mainUser) {
    const userAnchor = new Set();
    addNameTokens(userAnchor, mainUser);
    for (const sm of sysMsgs) {
      extractAnchoredAliases(extractMessageText(sm).slice(0, 12000), excluded, userAnchor);
    }
  }

  return { mainChar, mainUser, excluded };
}

function stripMetaBlocks(raw) {
  let s = String(raw || '');
  s = s.replace(META_STRIP_RE, '\n');
  s = s.replace(/<!--[\s\S]*?-->/g, ' ');
  return s;
}

function cleanAttrSpeaker(val) {
  return String(val || '')
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripToScanLines(noMetaRaw) {
  let s = String(noMetaRaw || '');
  // Convert HTML block tags AND custom dialogue/msg tags into newlines so action beats & quotes separate cleanly
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(
    /<\/?(?:div|p|h[1-6]|li|tr|section|article|header|footer|blockquote|hr|[a-zA-Z][\w:-]*(?:dialogue|speech|msg|message|quote|chat|bubble|line))\b[^>]*>/gi,
    '\n',
  );
  s = s.replace(/<[^>]+>/g, ' ');
  s = s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
  s = s.replace(/[*_`~]+/g, '');
  s = s.replace(/\r\n?/g, '\n');
  return s;
}

function isCleanNpcName(rawName, excludedSet) {
  const clean = String(rawName || '').replace(/\s+/g, ' ').trim();
  if (!clean) return false;
  const fullLow = clean.toLowerCase();
  if (fullLow === 'example text' || fullLow === 'sample text') return false;
  const parts = clean.split(' ');
  if (parts.length < 1 || parts.length > 2) return false;
  for (const p of parts) {
    if (!NAME_PART_FULL_RE.test(p)) return false;
    const low = p.toLowerCase();
    if (EXCLUDED_STOPWORDS.has(low) || excludedSet.has(low)) return false;
  }
  return true;
}

function makeSnippet(text, matchIndex, matchLen, targetName) {
  if (!text) return '';
  let center = matchIndex || 0;
  let span = matchLen || 0;
  if (targetName) {
    const pos = text.indexOf(targetName, Math.max(0, center - 8));
    if (pos >= 0 && pos <= center + span + 24) {
      center = pos;
      span = targetName.length;
    }
  }
  const clean = text.replace(/\s+/g, ' ');
  const start = Math.max(0, center - 24);
  const end = Math.min(clean.length, center + span + 30);
  let slice = clean.slice(start, end).replace(/\s+/g, ' ').trim();
  if (start > 0) slice = `…${slice}`;
  if (end < clean.length) slice = `${slice}…`;
  return slice.slice(0, 84);
}

function scanTextsForNpcs(st, chatKey, textList, excludedSet, tracker) {
  if (!Array.isArray(textList) || !textList.length) {
    tracker.lastScanAt = Date.now();
    tracker.lastScanMsgCount = 0;
    tracker.lastScanFound = 0;
    tracker.lastScanChars = 0;
    return false;
  }

  const manualList = Array.isArray(st.livingWorld.castByChat[chatKey])
    ? st.livingWorld.castByChat[chatKey]
    : [];
  const manualNames = new Set(manualList.map((m) => m.name.toLowerCase()));
  const manualTokens = new Set();
  for (const m of manualList) {
    for (const part of m.name.toLowerCase().split(/\s+/)) {
      if (part.length >= 3) manualTokens.add(part);
    }
  }
  const dismissed = new Set(
    Array.isArray(st.livingWorld.dismissedByChat[chatKey])
      ? st.livingWorld.dismissedByChat[chatKey]
      : [],
  );

  const CUE_RANK = {
    'dialogue tag': 5,
    'speaker tag': 4,
    'texted/called': 3,
    'action beat': 2.5,
    spoke: 2,
    addressed: 1.6,
    mentioned: 1,
  };

  const stats = new Map();
  const bump = (rawName, pts, cue, msgIdx, snippetText) => {
    const name = String(rawName || '').replace(/\s+/g, ' ').trim();
    if (!isCleanNpcName(name, excludedSet)) return;
    const low = name.toLowerCase();
    if (dismissed.has(low) || manualNames.has(low)) return;
    if (!low.includes(' ') && manualTokens.has(low)) return;

    let rec = stats.get(low);
    if (!rec) {
      rec = { name, score: 0, hits: 0, cue, evidence: '', lastIdx: msgIdx };
      stats.set(low, rec);
    }
    rec.score += pts;
    rec.hits += 1;
    if (msgIdx >= rec.lastIdx) rec.lastIdx = msgIdx;
    const cueRank = CUE_RANK[cue] || 1;
    const prevRank = CUE_RANK[rec.cue] || 0;
    const cleanSnip = String(snippetText || '').replace(/\s+/g, ' ').trim().slice(0, 84);
    if (cueRank >= prevRank) {
      rec.cue = cue;
      if (cleanSnip) rec.evidence = cleanSnip;
    } else if (!rec.evidence && cleanSnip) {
      rec.evidence = cleanSnip;
    }
  };

  const reOpenTag = /<([a-zA-Z][\w:-]*)\b([^>]*)>/g;
  const reSpeakerAttr = /\b(speaker|data-speaker|character|char|sender|voice|npc|who|from)\s*=\s*["']([^"'<>]{1,48})["']/i;
  const reNameAttr = /\b(name)\s*=\s*["']([^"'<>]{1,48})["']/i;

  const reHdr = new RegExp(
    `^[\\s—–―\\-=_*•✦✧◆◇▪▸►|¦\\/\\[\\]#()·:▁▂▃▄▅▆▇█▏▎▍▌▋▊▉░▒▓│┃┆┇┊┋║]{0,24}(${FULL_NAME_SRC})[\\s—–―\\-=_*•✦✧◆◇▪▸►|¦\\/\\[\\]#()·:▁▂▃▄▅▆▇█▏▎▍▌▋▊▉░▒▓│┃┆┇┊┋║]{0,28}$`,
  );
  const reCol = new RegExp(`^(${FULL_NAME_SRC})\\s*:\\s*\\S`);
  const reQuoteStart = /^[\s✦✧◆◇•·\-—–―>]*["“]/;
  const reActionSubj = new RegExp(`^(${FULL_NAME_SRC})\\s+([a-z']+)\\b`);

  const reA1 = new RegExp(
    `\\b(?:text|message|call|missed calls?|voicemail|note|email|ping|dm|notification)s?\\s+from\\s+(${FULL_NAME_SRC})\\b`,
    'g',
  );
  const reA2 = new RegExp(`\\b(${FULL_NAME_SRC})\\s+(?:texted|messaged|called|rang|phoned|emailed|pinged)\\b`, 'g');
  const reA3 = new RegExp(`\\b(${FULL_NAME_SRC})['’]s\\s+(?:text|message|call|voicemail|number|contact|phone)\\b`, 'g');
  const reB1 = new RegExp(
    `\\b(${FULL_NAME_SRC})\\s+(?:said|asked|replied|answered|muttered|whispered|yelled|shouted|laughed|chuckled|scoffed|snorted|groaned|sighed|grinned|smirked|snapped|teased|added|chimed|interrupted|offered|warned|reminded|barked|drawled|hummed|nodded|shrugged|leaned|stepped|knocked|waved|handed|passed|tossed|glanced|frowned|walked in|stopped by|dropped by|showed up)\\b`,
    'g',
  );
  const reB2 = new RegExp(
    `["”][^"”]{1,140}["”]\\s*,?\\s*(?:said|asked|muttered|called|teased|added|replied|snapped|whispered|laughed|scoffed)\\s+(${FULL_NAME_SRC})\\b`,
    'g',
  );
  const rePoss = new RegExp(`\\b(${FULL_NAME_SRC})['’]s\\s+([a-z]{2,18})\\b`, 'g');
  const reQuotes = /["“]([^"”]{2,320})["”]/g;
  const reAddrMid = new RegExp(`,\\s*(${NAME_PART_SRC})\\s*(?:[,.!?…—–]|-(?![a-z]))`, 'g');
  const reAddrEnd = new RegExp(`,\\s*(${NAME_PART_SRC})\\s*$`, 'g');
  const reVocative = /\b([A-Z][a-z]{1,14})-(?:ah|ya|ssi|nim|hyung|noona|oppa|unnie|san|kun|chan|sama|senpai|sensei)\b/g;
  const reC1 = new RegExp(
    `\\b(?:tell|told|ask|asked|text|texted|call|called|meet|met|saw|seen|blame|blamed|ignore|ignored|check on|heard from|spoke to|spoke with|talked to|talked with|waiting on|waiting for|away from|toward|towards|beside|behind|near)\\s+(${FULL_NAME_SRC})\\b`,
    'g',
  );

  const checkActionPara = (para, msgIdx) => {
    const sents = para.split(/(?<=[.!?])\s+/);
    for (let si = 0; si < sents.length; si++) {
      const sent = sents[si].trim();
      const ms = sent.match(reActionSubj);
      if (ms && ACTION_BEAT_VERB_RE.test((ms[2] || '').toLowerCase())) {
        bump(ms[1], 2.0, 'action beat', msgIdx, sent.slice(0, 82));
      }
    }
  };

  let totalChars = 0;
  for (let i = 0; i < textList.length; i++) {
    const raw = textList[i];
    const rawStr = typeof raw === 'string' ? raw : raw && raw.text ? raw.text : '';
    const msgName = raw && typeof raw === 'object' && raw.name ? String(raw.name).trim() : '';
    if (msgName) {
      bump(msgName, 3.0, 'speaker tag', i, `${msgName}: (message speaker)`);
    }
    if (!rawStr) continue;

    // 0. Strip reasoning/HUD meta blocks, then extract XML/HTML dialogue tag speaker attrs BEFORE stripping tags!
    const noMeta = stripMetaBlocks(rawStr);
    reOpenTag.lastIndex = 0;
    for (const tm of noMeta.matchAll(reOpenTag)) {
      const tagName = (tm[1] || '').toLowerCase();
      const attrs = tm[2] || '';
      if (!attrs || HTML_SKIP_NAME_TAGS.has(tagName)) continue;

      const sm = attrs.match(reSpeakerAttr);
      if (sm) {
        const cand = cleanAttrSpeaker(sm[2]);
        bump(cand, 3.5, 'dialogue tag', i, `<${tagName} ${sm[1]}="${sm[2]}">`);
        continue;
      }
      if (!HTML_GENERIC_TAGS.has(tagName)) {
        const nm = attrs.match(reNameAttr);
        if (nm) {
          const cand = cleanAttrSpeaker(nm[2]);
          bump(cand, 3.0, 'dialogue tag', i, `<${tagName} ${nm[1]}="${nm[2]}">`);
        }
      }
    }

    const text = stripToScanLines(noMeta);
    if (!text) continue;
    totalChars += text.length;

    const paras = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);

    // 1. Movement / action-beat paragraphs right before/after a quote line (NO "said" needed!)
    for (let pi = 0; pi < paras.length; pi++) {
      if (!reQuoteStart.test(paras[pi])) continue;
      if (pi > 0 && !reQuoteStart.test(paras[pi - 1]) && !paras[pi - 1].startsWith('『')) {
        checkActionPara(paras[pi - 1], i);
      }
      if (
        pi + 1 < paras.length &&
        !reQuoteStart.test(paras[pi + 1]) &&
        !paras[pi + 1].startsWith('『') &&
        !(pi + 2 < paras.length && reQuoteStart.test(paras[pi + 2]))
      ) {
        checkActionPara(paras[pi + 1], i);
      }
    }

    // 2. Stylized speaker headers & line-start `Name:` tags
    for (let li = 0; li < paras.length; li++) {
      const ln = paras[li];
      if (ln.length <= 72) {
        const mh = ln.match(reHdr);
        if (mh) {
          const cand = mh[1];
          const decorated = ln !== cand;
          if (decorated || cand.includes(' ')) {
            bump(cand, cand.includes(' ') ? 3.0 : 2.0, 'speaker tag', i, ln);
            continue;
          }
        }
      }
      const mc = ln.match(reCol);
      if (mc) bump(mc[1], 2.5, 'speaker tag', i, ln);
    }

    // 3. Phone / message / call cues
    reA1.lastIndex = 0;
    for (const m of text.matchAll(reA1)) bump(m[1], 2.5, 'texted/called', i, makeSnippet(text, m.index, m[0].length, m[1]));
    reA2.lastIndex = 0;
    for (const m of text.matchAll(reA2)) bump(m[1], 2.5, 'texted/called', i, makeSnippet(text, m.index, m[0].length, m[1]));
    reA3.lastIndex = 0;
    for (const m of text.matchAll(reA3)) bump(m[1], 2.0, 'texted/called', i, makeSnippet(text, m.index, m[0].length, m[1]));

    // 4. Dialogue tags / spoken action verbs
    reB1.lastIndex = 0;
    for (const m of text.matchAll(reB1)) bump(m[1], 1.5, 'spoke', i, makeSnippet(text, m.index, m[0].length, m[1]));
    reB2.lastIndex = 0;
    for (const m of text.matchAll(reB2)) bump(m[1], 2.0, 'spoke', i, makeSnippet(text, m.index, m[0].length, m[1]));

    // 5. General possessive (`Johnny's line of sight`, `Soap's grin`, skipping contractions)
    rePoss.lastIndex = 0;
    for (const m of text.matchAll(rePoss)) {
      const follower = (m[2] || '').toLowerCase();
      if (NON_POSS_FOLLOWERS.has(follower)) continue;
      bump(m[1], 1.5, 'mentioned', i, makeSnippet(text, m.index, m[0].length, m[1]));
    }

    // 6. Direct address & Korean/Japanese honorific vocatives inside quotes (`"Shut it, Soap."`, `"oi, Chan-ah,"`)
    reQuotes.lastIndex = 0;
    for (const qm of text.matchAll(reQuotes)) {
      const q = qm[1] || '';
      reAddrMid.lastIndex = 0;
      for (const am of q.matchAll(reAddrMid)) bump(am[1], 1.6, 'addressed', i, qm[0]);
      reAddrEnd.lastIndex = 0;
      for (const am2 of q.matchAll(reAddrEnd)) bump(am2[1], 1.6, 'addressed', i, qm[0]);
      reVocative.lastIndex = 0;
      for (const vm of q.matchAll(reVocative)) bump(vm[1], 1.8, 'addressed', i, qm[0]);
    }

    // 7. Social mentions & spatial proximity
    reC1.lastIndex = 0;
    for (const m of text.matchAll(reC1)) bump(m[1], 1.0, 'mentioned', i, makeSnippet(text, m.index, m[0].length, m[1]));
  }

  // Merge standalone first/last name hits (`Johnny`) into full names (`Johnny MacTavish`)
  const fullKeys = Array.from(stats.keys()).filter((k) => k.includes(' '));
  for (const fk of fullKeys) {
    if (!stats.has(fk)) continue;
    const parts = fk.split(' ');
    const first = parts[0];
    const last = parts[parts.length - 1];
    for (const sk of Array.from(stats.keys())) {
      if (sk === fk || sk.includes(' ')) continue;
      if (sk === first || sk === last) {
        const tgt = stats.get(fk);
        const src = stats.get(sk);
        tgt.score += src.score;
        tgt.hits += src.hits;
        if (src.lastIdx > tgt.lastIdx) tgt.lastIdx = src.lastIdx;
        if ((CUE_RANK[src.cue] || 0) > (CUE_RANK[tgt.cue] || 0)) {
          tgt.cue = src.cue;
          tgt.evidence = src.evidence;
        }
        stats.delete(sk);
      }
    }
  }

  const prevAuto = Array.isArray(st.livingWorld.autoByChat[chatKey])
    ? st.livingWorld.autoByChat[chatKey]
    : [];
  const prevByLow = new Map(prevAuto.map((m) => [m.name.toLowerCase(), m]));

  const merged = [];
  const used = new Set();
  for (const prev of prevAuto) {
    if (!isCleanNpcName(prev.name, excludedSet)) continue;
    const low = prev.name.toLowerCase();
    if (dismissed.has(low) || manualNames.has(low)) continue;
    if (!low.includes(' ') && manualTokens.has(low)) continue;
    if (prev.statusLocked) {
      const fresh = stats.get(low);
      merged.push({
        ...prev,
        cue: fresh ? fresh.cue : prev.cue || '',
        evidence: fresh && fresh.evidence ? fresh.evidence : prev.evidence || '',
        hits: fresh ? fresh.hits : prev.hits || 0,
      });
      used.add(low);
    }
  }

  const activeThresholdIdx = Math.max(0, textList.length - 3);
  const candidates = Array.from(stats.values())
    .filter((rec) => rec.score >= 1.5)
    .sort((a, b) => b.score - a.score || b.lastIdx - a.lastIdx);

  for (const rec of candidates) {
    const low = rec.name.toLowerCase();
    if (used.has(low)) continue;
    const prev = prevByLow.get(low);
    const derivedStatus = rec.lastIdx >= activeThresholdIdx ? 'active' : 'offscreen';
    const nextStatus = prev && prev.statusLocked ? prev.status : derivedStatus;
    merged.push({
      id: prev ? prev.id : `auto_${low.replace(/\s+/g, '_')}`,
      name: rec.name,
      tie: prev ? prev.tie || '' : '',
      cue: rec.cue,
      evidence: rec.evidence,
      hits: rec.hits,
      status: nextStatus,
      source: 'auto',
      statusLocked: prev ? Boolean(prev.statusLocked) : false,
    });
    used.add(low);
    if (merged.length >= MAX_AUTO_PER_CHAT) break;
  }

  if (merged.length < MAX_AUTO_PER_CHAT) {
    for (const prev of prevAuto) {
      if (!isCleanNpcName(prev.name, excludedSet)) continue;
      const low = prev.name.toLowerCase();
      if (used.has(low) || dismissed.has(low) || manualNames.has(low)) continue;
      if (!low.includes(' ') && manualTokens.has(low)) continue;
      merged.push({ ...prev, status: 'offscreen' });
      used.add(low);
      if (merged.length >= MAX_AUTO_PER_CHAT) break;
    }
  }

  tracker.lastScanAt = Date.now();
  tracker.lastScanMsgCount = textList.length;
  tracker.lastScanFound = candidates.length;
  tracker.lastScanChars = totalChars;

  const prevSig = JSON.stringify(
    prevAuto.map((m) => [m.name, m.status, m.cue, m.evidence, m.hits, m.statusLocked]),
  );
  const nextSig = JSON.stringify(
    merged.map((m) => [m.name, m.status, m.cue, m.evidence, m.hits, m.statusLocked]),
  );
  if (prevSig !== nextSig) {
    st.livingWorld.autoByChat[chatKey] = merged;
    return true;
  }
  return false;
}

function computeDiceWeights(sceneMode, cast, lastPulseKind, quietGuard) {
  if (quietGuard && sceneMode === 'quiet') {
    return {
      held: true,
      raw: { voices: 0, contact: 0, pivot: 0, npc_char: 0 },
      pct: { voices: 0, contact: 0, pivot: 0, npc_char: 0 },
    };
  }

  let base;
  switch (sceneMode) {
    case 'public':
      base = { voices: 35, npc_char: 35, pivot: 20, contact: 10 };
      break;
    case 'transit':
      base = { voices: 35, pivot: 30, contact: 20, npc_char: 15 };
      break;
    case 'idle':
      base = { pivot: 38, contact: 34, npc_char: 16, voices: 12 };
      break;
    default:
      base = { voices: 25, contact: 25, pivot: 25, npc_char: 25 };
      break;
  }

  const hasActive = cast.some((m) => m.status === 'active');
  const hasOffscreen = cast.some((m) => m.status === 'offscreen');
  if (hasActive) base.npc_char += 15;
  if (hasOffscreen) base.contact += 12;

  if (lastPulseKind && base[lastPulseKind] !== undefined) {
    base[lastPulseKind] = Math.max(2, Math.round(base[lastPulseKind] * 0.25));
  }

  const total = VALID_PULSE_KINDS.reduce((acc, k) => acc + base[k], 0) || 1;
  const pct = {};
  let sumPct = 0;
  for (let i = 0; i < VALID_PULSE_KINDS.length; i++) {
    const k = VALID_PULSE_KINDS[i];
    if (i === VALID_PULSE_KINDS.length - 1) {
      pct[k] = Math.max(0, 100 - sumPct);
    } else {
      const p = Math.round((base[k] / total) * 100);
      pct[k] = p;
      sumPct += p;
    }
  }

  return { held: false, raw: base, pct };
}

function rollWeightedPulse(sceneMode, cast, lastPulseKind, quietGuard) {
  const weights = computeDiceWeights(sceneMode, cast, lastPulseKind, quietGuard);
  if (weights.held) return null;
  const total = VALID_PULSE_KINDS.reduce((acc, k) => acc + weights.raw[k], 0);
  if (total <= 0) return 'voices';
  let r = Math.random() * total;
  for (const k of VALID_PULSE_KINDS) {
    r -= weights.raw[k];
    if (r <= 0) return k;
  }
  return VALID_PULSE_KINDS[0];
}

function getAutoTriggerChance(turnCount, sceneMode) {
  const bonus = sceneMode === 'public' ? 0.12 : 0;
  if (turnCount < 2) return 0;
  if (turnCount === 2) return Math.min(0.65, 0.25 + bonus);
  if (turnCount === 3) return Math.min(0.85, 0.5 + bonus);
  if (turnCount === 4) return Math.min(0.95, 0.75 + bonus);
  return 1.0;
}

function formatCastList(members) {
  return members
    .map((m) => {
      if (!m.tie) return m.name;
      return `${m.name} (${m.tie})`;
    })
    .join('; ');
}

function buildSceneCastBlock(lw, chatKey, sceneMode) {
  if (!lw.worldEnabled || !lw.includeCast) return '';
  if (lw.quietGuard && sceneMode === 'quiet') return '';

  const cast = getCombinedCast(lw, chatKey);
  if (!cast.length) return '';
  const active = cast.filter((m) => m.status === 'active');
  const offscreen = cast.filter((m) => m.status === 'offscreen');
  if (!active.length && !offscreen.length) return '';

  const lines = [];
  if (active.length) {
    lines.push(`- In-play/nearby ties: ${formatCastList(active)}.`);
  }
  if (offscreen.length) {
    lines.push(
      `- Off-screen ties (may text, call, or come up organically): ${formatCastList(offscreen)}.`,
    );
  }
  return `[Scene Cast — recurring people in this chat's world; keep their own voices & agendas:]\n${lines.join('\n')}`;
}

function buildPulseBlock(kind, sceneMode, lw, chatKey) {
  const cast = getCombinedCast(lw, chatKey);
  const activeNames = cast.filter((m) => m.status === 'active').map((m) => m.name);
  const offNames = cast.filter((m) => m.status === 'offscreen').map((m) => m.name);
  const activeHint = activeNames.length ? ` (e.g., ${activeNames.slice(0, 3).join(', ')})` : '';
  const offHint = offNames.length ? ` (e.g., ${offNames.slice(0, 3).join(', ')})` : '';

  const isManualInQuiet = lw.quietGuard && sceneMode === 'quiet';

  let body = '';
  switch (kind) {
    case 'voices':
      body = isManualInQuiet
        ? 'Keep the private room undisturbed, but let one faint ambient sound drift past outside the door/window—a muffled voice in the hall or street—with a single short quoted fragment.'
        : 'Do NOT compress nearby people into vague summaries like "quiet murmurs" or "people chatted." Slip in 1-2 concrete overheard fragments from distinct people nearby, each with a quick visual tag and a short quoted line (mid-thought feels real). Invent fresh strangers and words; keep them passing texture unless {{char}} or {{user}} reacts.';
      break;

    case 'contact':
      body = `Slip in one small sign that life keeps moving off-screen: a buzzing phone with a short quoted text preview, a missed call, a reminder, or an errand ping from someone {{char}} knows${offHint || activeHint}. Have {{char}} react naturally—groaning, muttering, brushing it off, or mentioning who it is.`;
      break;

    case 'pivot':
      body = isManualInQuiet
        ? 'Give {{char}} one unprompted, low-pressure impulse that fits their personality and the private mood—getting water or food, or pitching a casual spot to hit later/tomorrow—without railroading {{user}}.'
        : 'Give {{char}} one unprompted, personality-true urge to shift momentum—suggesting a nearby spot, stepping outside for air/coffee/food, pulling {{user}} down a side street, or pitching an impulse plan. Keep it natural—an offer or small action, not railroading {{user}}.';
      break;

    case 'npc_char':
      if (activeNames.length) {
        body = `Let one of {{char}}'s active ties${activeHint} cross paths with the scene and speak directly TO {{char}}—not solely {{user}}—with a distinct cadence, one crisp quoted line (teasing, questioning, interrupting, or dropping a dry comment in front of {{user}}), then return to their own business.`;
      } else {
        body =
          'Bring in one minor NPC—regular, coworker, neighbor, or familiar staff member—who speaks directly TO {{char}}, not solely {{user}}. Give them a distinct tone and one crisp quoted line aimed at {{char}} (teasing, asking, interrupting, or dry commentary), then let them drift back to their own business.';
      }
      break;
  }

  return `[World Beat — ${PULSE_LABELS[kind]}; weave in 1 crisp beat naturally without mentioning instructions:]\n- ${body}`;
}

function buildDialsBlock(st) {
  const lines = [];
  for (const id of st.activeDials) {
    const def = DIAL_MAP.get(id) || st.customDials.find((d) => d.id === id);
    if (def) lines.push(`- ${def.instruction}`);
  }
  const cleanWhisper = String(st.whisper || '').trim();
  if (cleanWhisper) {
    lines.push(`- ${cleanWhisper}`);
  }
  if (!lines.length) return '';
  return `[Silent Director — subtle pacing & tone guidance for this reply; follow naturally without mentioning or acknowledging these instructions:]\n${lines.join('\n')}`;
}

function buildAntiSlopBlock(cfg) {
  if (!cfg.enabled) return '';

  const rules = [];
  if (cfg.level === 'light' || cfg.level === 'strict') {
    rules.push(
      'Avoid overused AI prose clichés and stock metaphors: "smell of ozone", "white knuckles", "breath hitched", "heart skipped a beat", "shiver down the spine", "smile didn\'t reach his/her eyes", "ghost of a smile", "air thickened", "silence stretched/hung", "jaw ticked/clenched", "something shifted inside", "it wasn\'t a question", and formulaic "not X, but Y" contrasts.',
    );
  }
  if (cfg.level === 'strict') {
    rules.push(
      'Avoid repetitive stock body-language and melodramatic dialogue tags (growled, purred, husky/hoarse whisper, eyes darkened, predatory, dangerously low/close, towering, claiming, ministrations). Ground reactions in specific, original physical details and natural subtext instead.',
    );
  }
  if (cfg.customBans.length > 0) {
    rules.push(
      `Do NOT use any of these banned words or phrases (or close variations): ${cfg.customBans.map((w) => `"${w}"`).join(', ')}.`,
    );
  }
  if (!rules.length) return '';
  return `[Anti-Slop Prose Guardrail — keep writing fresh, grounded, and natural:]\n${rules.map((r) => `- ${r}`).join('\n')}`;
}

function buildQuietHoldNote() {
  return '[Scene Boundary: This is a private/bedroom scene. Do NOT interrupt with phone calls, texts, knocks, crowds, or NPCs looking for {{user}} or {{char}}.]';
}

function buildDirective(st, chatKey, pulseToInject, sceneMode, isPreview) {
  const lw = st.livingWorld;
  const dialsText = buildDialsBlock(st);
  const castText = buildSceneCastBlock(lw, chatKey, sceneMode);
  const pulseText = pulseToInject ? buildPulseBlock(pulseToInject, sceneMode, lw, chatKey) : '';
  const slopText = buildAntiSlopBlock(st.antiSlop);
  const quietHold = lw.worldEnabled && lw.quietGuard && sceneMode === 'quiet' && !pulseToInject ? buildQuietHoldNote() : '';

  const parts = [quietHold, castText, dialsText, pulseText, slopText].filter(Boolean);

  if (isPreview && !pulseToInject && lw.worldEnabled && lw.autoPulse) {
    const tracker = getTracker(chatKey);
    const cast = getCombinedCast(lw, chatKey);
    if (lw.quietGuard && sceneMode === 'quiet') {
      parts.push('[World Dice: PAUSED — Bedroom / Quiet Mode blocks all interruptions here.]');
    } else if (lw.intervalMode === 'auto') {
      const chance = Math.round(getAutoTriggerChance(tracker.turnCount + 1, sceneMode) * 100);
      const weights = computeDiceWeights(sceneMode, cast, tracker.lastPulseKind, lw.quietGuard);
      const top = VALID_PULSE_KINDS.map((k) => `${PULSE_LABELS[k]} ${weights.pct[k]}%`).join(' · ');
      parts.push(`[World Dice Preview (${SCENE_LABELS[sceneMode]}): ~${chance}% chance next reply | ${top}]`);
    } else {
      const turnsLeft = Math.max(1, lw.interval - tracker.turnCount);
      const weights = computeDiceWeights(sceneMode, cast, tracker.lastPulseKind, lw.quietGuard);
      const top = VALID_PULSE_KINDS.map((k) => `${PULSE_LABELS[k]} ${weights.pct[k]}%`).join(' · ');
      parts.push(
        `[World Dice Preview (${SCENE_LABELS[sceneMode]}): rolls in ${turnsLeft} ${turnsLeft === 1 ? 'reply' : 'replies'} | ${top}]`,
      );
    }
  }

  return {
    text: parts.join('\n\n'),
    hasDials: Boolean(dialsText),
    hasCast: Boolean(castText),
    hasPulse: Boolean(pulseText),
    hasQuietHold: Boolean(quietHold),
    hasAntiSlop: Boolean(slopText),
  };
}

// ---------- Persistent Extension State (extensionSettings.silent_director) ----------
const runtimeTrackers = new Map();
let pendingTurn = null;
let didBootCleanup = false;
let uiSyncHook = null;
let showNewForm = false;
let showCastForm = false;
let showNpcList = false;
let editingCastId = null;
let showPreview = false;
let rescanNote = '';
let isOpen = false;
let openSections = new Set(['pulse']);

try {
  const savedSec = JSON.parse(localStorage.getItem(SEC_KEY) || 'null');
  if (Array.isArray(savedSec)) {
    openSections = new Set(savedSec.filter((x) => x === 'pulse' || x === 'dials' || x === 'antislop'));
  }
  const savedUi = JSON.parse(localStorage.getItem(UI_KEY) || 'null');
  if (savedUi && typeof savedUi === 'object') {
    showNpcList = Boolean(savedUi.showNpcList);
    showPreview = Boolean(savedUi.showPreview);
  }
} catch {}

function saveUiPrefs() {
  try { localStorage.setItem(UI_KEY, JSON.stringify({ showNpcList, showPreview })); } catch {}
}

function saveOpenSections() {
  try { localStorage.setItem(SEC_KEY, JSON.stringify(Array.from(openSections))); } catch {}
}

function ensureStore(ctx) {
  const c = ctx || getStContext();
  if (!c || !c.extensionSettings) {
    return {
      activeDials: [],
      whisper: '',
      sticky: false,
      showTopBarIcon: true,
      antiSlop: { ...DEFAULT_ANTISLOP, customBans: [] },
      customDials: [],
      livingWorld: {
        ...DEFAULT_LIVING_WORLD,
        castByChat: {},
        autoByChat: {},
        dismissedByChat: {},
        chatMeta: {},
      },
    };
  }

  let st = c.extensionSettings[EXT_KEY];
  let mutated = false;
  if (!st || typeof st !== 'object') {
    st = {};
    c.extensionSettings[EXT_KEY] = st;
    mutated = true;
  }

  if (!Array.isArray(st.activeDials)) { st.activeDials = []; mutated = true; }
  if (typeof st.whisper !== 'string') { st.whisper = ''; mutated = true; }
  if (typeof st.sticky !== 'boolean') { st.sticky = false; mutated = true; }
  if (typeof st.showTopBarIcon !== 'boolean') { st.showTopBarIcon = true; mutated = true; }

  if (!st.antiSlop || typeof st.antiSlop !== 'object') {
    st.antiSlop = { ...DEFAULT_ANTISLOP, customBans: [] };
    mutated = true;
  } else {
    st.antiSlop.enabled = Boolean(st.antiSlop.enabled);
    st.antiSlop.level =
      st.antiSlop.level === 'strict' || st.antiSlop.level === 'custom' ? st.antiSlop.level : 'light';
    st.antiSlop.customBans = Array.isArray(st.antiSlop.customBans)
      ? st.antiSlop.customBans.map((x) => String(x || '').trim()).filter(Boolean).slice(0, 60)
      : [];
  }

  if (!Array.isArray(st.customDials)) {
    st.customDials = [];
    mutated = true;
  } else {
    st.customDials = st.customDials
      .filter((d) => d && typeof d.id === 'string' && typeof d.label === 'string' && typeof d.instruction === 'string')
      .map((d) => ({
        id: String(d.id),
        icon: String(d.icon || '✨').slice(0, 4),
        label: String(d.label).trim().slice(0, 32),
        instruction: String(d.instruction).trim().slice(0, 320),
      }))
      .filter((d) => d.label && d.instruction)
      .slice(0, 24);
  }

  if (!st.livingWorld || typeof st.livingWorld !== 'object') {
    st.livingWorld = {
      ...DEFAULT_LIVING_WORLD,
      castByChat: {},
      autoByChat: {},
      dismissedByChat: {},
      chatMeta: {},
    };
    mutated = true;
  } else {
    const lw = st.livingWorld;
    lw.worldEnabled = typeof lw.worldEnabled === 'boolean' ? lw.worldEnabled : true;
    lw.autoPulse = typeof lw.autoPulse === 'boolean' ? lw.autoPulse : true;
    lw.intervalMode = lw.intervalMode === 'fixed' ? 'fixed' : 'auto';
    lw.interval = clampInterval(lw.interval);
    lw.quietGuard = typeof lw.quietGuard === 'boolean' ? lw.quietGuard : true;
    lw.includeCast = typeof lw.includeCast === 'boolean' ? lw.includeCast : true;
    lw.autoDetectNpcs = typeof lw.autoDetectNpcs === 'boolean' ? lw.autoDetectNpcs : true;
    lw.castByChat = normalizeMapOfCast(lw.castByChat, 'manual', MAX_MANUAL_PER_CHAT);
    lw.autoByChat = normalizeMapOfCast(lw.autoByChat, 'auto', MAX_AUTO_PER_CHAT);
    lw.dismissedByChat = normalizeDismissedMap(lw.dismissedByChat);
    lw.chatMeta = normalizeChatMeta(lw.chatMeta);
  }

  // Clean one-turn stale dials if Sticky is OFF on fresh page load (never persisted)
  if (!didBootCleanup) {
    didBootCleanup = true;
    if (!st.sticky && (st.activeDials.length || st.whisper)) {
      st.activeDials = [];
      st.whisper = '';
      mutated = true;
    }
  }

  if (mutated) saveStore(c);
  return st;
}

function saveStore(ctx, keepChatKey) {
  const c = ctx || getStContext();
  if (!c) return;
  const st = c.extensionSettings?.[EXT_KEY];
  if (st && st.livingWorld && keepChatKey) {
    pruneOldChats(st.livingWorld, keepChatKey);
  }
  if (typeof c.saveSettingsDebounced === 'function') {
    c.saveSettingsDebounced();
  }
}

function touchChatMeta(st, chatKey, label) {
  if (!chatKey) return;
  const meta = st.livingWorld.chatMeta[chatKey] || { label: '', updatedAt: 0 };
  if (label && String(label).trim()) meta.label = String(label).trim().slice(0, 42);
  meta.updatedAt = Date.now();
  st.livingWorld.chatMeta[chatKey] = meta;
}

function getTracker(chatKey) {
  const k = chatKey || '__no_chat__';
  let t = runtimeTrackers.get(k);
  if (!t) {
    t = {
      turnCount: 0,
      forcePulse: false,
      forcedKind: null,
      lastPulseKind: null,
      lastRollReason: '',
      lastFiredTurn: -1,
      lastSceneMode: 'neutral',
      heldByQuiet: false,
      lastScanAt: 0,
      lastScanMsgCount: 0,
      lastScanFound: 0,
      lastScanChars: 0,
      lastMainChar: '',
      lastMainUser: '',
      autoExcludedChars: [],
      cachedTexts: [],
      cachedExcluded: [],
    };
    runtimeTrackers.set(k, t);
  }
  return t;
}

function buildStIdentityContext(ctx, rawChat) {
  const extraCtx = {};
  const groupMembers = [];
  let cardSystemBlob = '';

  if (ctx) {
    if (ctx.name1 && String(ctx.name1).trim()) extraCtx.userName = String(ctx.name1).trim();
    if (ctx.name2 && String(ctx.name2).trim()) extraCtx.characterName = String(ctx.name2).trim();

    if (ctx.characterId !== undefined && ctx.characterId !== null && Array.isArray(ctx.characters)) {
      const ch = ctx.characters[Number(ctx.characterId)];
      if (ch) {
        if (!extraCtx.characterName && ch.name) extraCtx.characterName = String(ch.name).trim();
        const cardParts = [
          ch.name ? `Name: ${ch.name}` : '',
          ch.description || '',
          ch.personality || '',
          ch.scenario || '',
          ch.data?.description || '',
          ch.data?.personality || '',
        ].filter(Boolean);
        cardSystemBlob = cardParts.join('\n').slice(0, 12000);
      }
    }

    if (ctx.groupId && Array.isArray(ctx.groups) && Array.isArray(ctx.characters)) {
      const grp = ctx.groups.find((g) => g && g.id === ctx.groupId);
      if (grp && Array.isArray(grp.members)) {
        for (const avatar of grp.members) {
          const mChar = ctx.characters.find((c) => c && c.avatar === avatar);
          if (mChar && mChar.name) groupMembers.push(String(mChar.name).trim());
        }
      }
    }
  }

  const normalized = normalizeStMessages(rawChat);
  const scanMsgs = cardSystemBlob
    ? [{ role: 'system', content: cardSystemBlob }, ...normalized]
    : normalized;

  return { extraCtx, groupMembers, normalized, scanMsgs };
}

function scanStChatForNpcs(st, chatKey, ctx, rawChat, tracker) {
  const { extraCtx, groupMembers, normalized, scanMsgs } = buildStIdentityContext(ctx, rawChat);
  if (!normalized.length) {
    tracker.lastScanAt = Date.now();
    tracker.lastScanMsgCount = 0;
    tracker.lastScanFound = 0;
    tracker.lastScanChars = 0;
    return false;
  }

  const recentSlice = normalized.slice(-24).map((m) => ({
    text: extractMessageText(m).slice(0, 6000),
    name: m.name || '',
  }));

  const { mainChar, mainUser, excluded } = detectIdentitiesAndExcluded(scanMsgs, extraCtx);
  for (const gm of groupMembers) addNameTokens(excluded, gm);

  const labelChar = groupMembers.length > 1
    ? `${groupMembers.slice(0, 2).join(', ')}${groupMembers.length > 2 ? ` +${groupMembers.length - 2}` : ''}`
    : mainChar;

  tracker.lastMainChar = labelChar;
  tracker.lastMainUser = mainUser;
  tracker.autoExcludedChars = Array.from(excluded).slice(0, 20);
  tracker.cachedTexts = recentSlice;
  tracker.cachedExcluded = Array.from(excluded);

  if (!st.livingWorld.autoDetectNpcs || !chatKey) return false;
  return scanTextsForNpcs(st, chatKey, recentSlice, excluded, tracker);
}

function buildPreviewText(st, chatKey) {
  const ck = chatKey || '__no_chat__';
  const tracker = getTracker(ck);
  const pulsePreviewKind = tracker.forcePulse ? tracker.forcedKind || 'voices' : null;
  return buildDirective(st, ck, pulsePreviewKind, tracker.lastSceneMode, true).text;
}

function applyExtensionPrompt(ctx, text) {
  const c = ctx || getStContext();
  if (!c || typeof c.setExtensionPrompt !== 'function') return;
  const posInChat = c.extensionPromptTypes?.IN_CHAT ?? PROMPT_TYPE_IN_CHAT;
  const roleSys = c.extensionPromptRoles?.SYSTEM ?? PROMPT_ROLE_SYSTEM;
  try {
    c.setExtensionPrompt(EXT_KEY, text || '', posInChat, 1, false, roleSys);
  } catch {}
}

function syncRestingPrompt(ctx) {
  const c = ctx || getStContext();
  if (!c) return;
  const st = ensureStore(c);
  const ck = getCurrentChatKey(c);
  const tracker = getTracker(ck);
  const pulsePreview = tracker.forcePulse ? tracker.forcedKind || 'voices' : null;
  const built = buildDirective(st, ck, pulsePreview, tracker.lastSceneMode, false);
  applyExtensionPrompt(c, built.text);
}

function computePulseStatus(st, ck) {
  const lw = st.livingWorld;
  const tracker = getTracker(ck);
  const combinedCast = getCombinedCast(lw, ck);
  const weights = computeDiceWeights(
    tracker.lastSceneMode,
    combinedCast,
    tracker.lastPulseKind,
    lw.quietGuard,
  );
  const turnsLeft = Math.max(1, lw.interval - tracker.turnCount);
  const heldByQuiet = lw.quietGuard && tracker.lastSceneMode === 'quiet';
  const nextChancePct = heldByQuiet
    ? 0
    : lw.intervalMode === 'auto'
      ? Math.round(getAutoTriggerChance(tracker.turnCount + 1, tracker.lastSceneMode) * 100)
      : tracker.turnCount + 1 >= lw.interval
        ? 100
        : 0;

  return {
    turnCount: tracker.turnCount,
    intervalMode: lw.intervalMode,
    interval: lw.interval,
    turnsLeft,
    nextChancePct,
    forcePulse: tracker.forcePulse,
    forcedKind: tracker.forcedKind,
    lastPulseKind: tracker.lastPulseKind,
    lastRollReason: tracker.lastRollReason,
    lastSceneMode: tracker.lastSceneMode,
    heldByQuiet,
    dicePct: weights.pct,
    diceHeld: weights.held,
  };
}

// ---------- SillyTavern Generate Interceptor ----------
globalThis.silentDirectorInterceptor = async function silentDirectorInterceptor(chat, _contextSize, _abort, type) {
  const ctx = getStContext();
  if (!ctx) return;
  const st = ensureStore(ctx);
  const ck = getCurrentChatKey(ctx);
  const tracker = getTracker(ck);
  const lw = st.livingWorld;
  const rawChat = Array.isArray(chat) ? chat : ctx.chat;

  const genType = String(type || 'normal').toLowerCase();
  const isDryRun = genType === 'dry_run' || genType === 'impersonate' || genType === 'quiet';
  const isRetry = genType === 'regenerate' || genType === 'swipe';
  const isContinue = genType === 'continue';

  touchChatMeta(st, ck, getCurrentChatLabel(ctx));

  let changedStorage = false;
  if (!isDryRun && !isContinue) {
    if (scanStChatForNpcs(st, ck, ctx, rawChat, tracker)) {
      changedStorage = true;
    }
  }

  const normalized = normalizeStMessages(rawChat);
  const sceneMode = detectSceneMode(normalized);
  const quietHeld = lw.quietGuard && sceneMode === 'quiet';
  if (!isDryRun) {
    tracker.lastSceneMode = sceneMode;
    tracker.heldByQuiet = quietHeld;
  }

  const combinedCast = getCombinedCast(lw, ck);
  const hasManualWorldDial = st.activeDials.some((id) => WORLD_DIAL_IDS.has(id));

  let pulseToInject = null;
  let wouldConsumeForce = false;
  let wouldRollPulse = null;
  let shouldBumpTurn = false;
  let shouldResetTurnOnManual = false;

  if (isDryRun || isContinue) {
    pulseToInject = null;
  } else if (tracker.forcePulse) {
    pulseToInject =
      tracker.forcedKind ||
      rollWeightedPulse(sceneMode, combinedCast, tracker.lastPulseKind, false) ||
      'voices';
    wouldConsumeForce = true;
  } else if (isRetry && tracker.turnCount === 0 && tracker.lastPulseKind && tracker.lastFiredTurn >= 0) {
    pulseToInject = quietHeld ? null : tracker.lastPulseKind;
  } else if (lw.worldEnabled && lw.autoPulse) {
    if (!quietHeld) {
      if (hasManualWorldDial) {
        if (!isRetry) shouldResetTurnOnManual = true;
      } else if (!isRetry) {
        const nextTurn = tracker.turnCount + 1;
        const shouldRoll =
          lw.intervalMode === 'auto'
            ? Math.random() < getAutoTriggerChance(nextTurn, sceneMode)
            : nextTurn >= lw.interval;
        if (shouldRoll) {
          const rolled = rollWeightedPulse(sceneMode, combinedCast, tracker.lastPulseKind, lw.quietGuard);
          if (rolled) {
            pulseToInject = rolled;
            wouldRollPulse = rolled;
          }
        } else {
          shouldBumpTurn = true;
        }
      }
    }
  }

  const built = buildDirective(st, ck, pulseToInject, sceneMode, false);
  applyExtensionPrompt(ctx, built.text);

  if (!isDryRun && !isContinue) {
    pendingTurn = {
      chatKey: ck,
      pulseToInject,
      wouldConsumeForce,
      wouldRollPulse,
      shouldBumpTurn,
      shouldResetTurnOnManual,
      consumeDials: !st.sticky && built.hasDials,
    };
  } else {
    pendingTurn = null;
  }

  if (changedStorage) saveStore(ctx, ck);
  uiSyncHook?.();
};

function commitPendingTurn() {
  if (!pendingTurn) return;
  const p = pendingTurn;
  pendingTurn = null;
  const ctx = getStContext();
  if (!ctx) return;
  const st = ensureStore(ctx);
  const tracker = getTracker(p.chatKey);
  let dirty = false;

  if (p.wouldConsumeForce) {
    tracker.lastPulseKind = p.pulseToInject;
    tracker.lastRollReason = tracker.forcedKind ? 'manual' : `dice (${SCENE_LABELS[tracker.lastSceneMode]})`;
    tracker.lastFiredTurn = 0;
    tracker.forcePulse = false;
    tracker.forcedKind = null;
    tracker.turnCount = 0;
  } else if (p.wouldRollPulse) {
    tracker.lastPulseKind = p.wouldRollPulse;
    tracker.lastRollReason = `${SCENE_LABELS[tracker.lastSceneMode]} dice`;
    tracker.lastFiredTurn = tracker.turnCount + 1;
    tracker.turnCount = 0;
  } else if (p.shouldResetTurnOnManual) {
    tracker.turnCount = 0;
  } else if (p.shouldBumpTurn) {
    tracker.turnCount += 1;
  }

  if (p.consumeDials) {
    st.activeDials = [];
    st.whisper = '';
    dirty = true;
  }

  if (dirty) saveStore(ctx, p.chatKey);
  syncRestingPrompt(ctx);
  uiSyncHook?.();
}

function cancelPendingTurn() {
  if (!pendingTurn) return;
  pendingTurn = null;
  const ctx = getStContext();
  if (ctx) syncRestingPrompt(ctx);
  uiSyncHook?.();
}

// ---------- UI Mount & Event Wiring ----------
function initUI() {
  const ctx = getStContext();
  if (!ctx) return;

  ensureStore(ctx);

  // Clean up any stale duplicates from hot reloads
  document.querySelectorAll('#sd_st_drawer').forEach((el) => el.remove());
  document.querySelectorAll('#sd_overlay').forEach((el) => el.remove());
  document.querySelectorAll('#sd_st_ext_panel').forEach((el) => el.remove());

  // 1. Top-Bar Button (in #top-settings-holder)
  const drawerWrap = document.createElement('div');
  drawerWrap.id = 'sd_st_drawer';
  drawerWrap.className = 'drawer';
  drawerWrap.innerHTML =
    '<div class="drawer-toggle">' +
    '<button type="button" id="sd_topbar_btn" class="drawer-icon interactable" title="Silent Director" aria-label="Silent Director" aria-expanded="false">' +
    TOPBAR_ICON_SVG +
    '<span class="sd-tb-badge sd-tb-hidden" id="sd_tb_badge"></span>' +
    '<span class="sd-tb-dot sd-tb-hidden" id="sd_tb_dot"></span>' +
    '</button></div>';

  const topBtn = drawerWrap.querySelector('#sd_topbar_btn');
  const tbBadgeEl = drawerWrap.querySelector('#sd_tb_badge');
  const tbDotEl = drawerWrap.querySelector('#sd_tb_dot');
  let lastBadgeKey = '';

  function placeTopBarBtn() {
    const st = ensureStore(getStContext());
    if (!st.showTopBarIcon) {
      if (drawerWrap.isConnected) drawerWrap.remove();
      return;
    }
    const holder = document.getElementById('top-settings-holder');
    if (holder) {
      if (topBtn.classList.contains('sd-fixed-fallback')) topBtn.classList.remove('sd-fixed-fallback');
      if (drawerWrap.parentElement !== holder) {
        const extDrawer = document.getElementById('extensions-settings-button');
        if (extDrawer && extDrawer.parentElement === holder) holder.insertBefore(drawerWrap, extDrawer);
        else holder.appendChild(drawerWrap);
      }
    } else {
      topBtn.classList.add('sd-fixed-fallback');
      topBtn.style.top = '8px';
      topBtn.style.right = '8px';
      if (drawerWrap.parentElement !== document.body) document.body.appendChild(drawerWrap);
    }
  }

  // 2. Compact Extensions Settings Drawer Panel
  const extPanel = document.createElement('div');
  extPanel.id = 'sd_st_ext_panel';
  extPanel.className = 'inline-drawer';
  extPanel.innerHTML = `
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>Silent Director</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <div class="sd-st-panel-body">
        <div class="sd-st-panel-status" id="sd_st_ext_status">Ready.</div>
        <label class="sd-st-panel-row" style="cursor:pointer;">
          <span>Show top-bar sliders icon</span>
          <input type="checkbox" id="sd_st_show_topbar" />
        </label>
        <button type="button" class="sd-st-open-btn" id="sd_st_open_btn">Open Silent Director</button>
      </div>
    </div>
  `;
  const extHost = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
  if (extHost) extHost.appendChild(extPanel);
  const extStatusEl = extPanel.querySelector('#sd_st_ext_status');
  const extShowTopChk = extPanel.querySelector('#sd_st_show_topbar');
  const extOpenBtn = extPanel.querySelector('#sd_st_open_btn');

  // 3. Semi-Transparent AMOLED Circuit Dropdown Overlay
  const overlay = document.createElement('div');
  overlay.id = 'sd_overlay';
  overlay.innerHTML = `
    <div class="sd-dropdown" id="sd_dropdown">
      <div class="sd-head">
        <div class="sd-head-left">
          <span class="sd-title">Silent Director</span>
          <span class="sd-chip-meta">1 Call</span>
        </div>
        <button type="button" class="sd-close" data-act="close" title="Close">${CLOSE_SVG}</button>
      </div>

      <div class="sd-warn" id="sd_warn"></div>

      <div class="sd-scroll" id="sd_scroll">
        <div class="sd-zigzag">
          <!-- 01: WORLD PULSE (LEFT) -->
          <div class="sd-sec side-left first" id="sd_sec_pulse">
            <i class="sd-node"></i>
            <button type="button" class="sd-sec-head" data-sec="pulse">
              <span class="sd-num">01</span>
              <span class="sd-sec-titles">
                <span class="sd-sec-title">World Pulse</span>
                <span class="sd-sec-sub" id="sd_pulse_sub">reads the scene · throws dice</span>
              </span>
              <span class="sd-sec-pill" id="sd_pulse_pill">AUTO</span>
              <span class="sd-plus">${PLUS_SVG}</span>
            </button>
            <div class="sd-sec-body">
              <div class="sd-row">
                <div>
                  <div class="sd-mini-title">World Pulse</div>
                  <div class="sd-sub">Master toggle — off disables all beats, cast & hold notes.</div>
                </div>
                <button type="button" class="sd-switch" id="sd_world_switch" data-act="toggleWorldEnabled" aria-label="Toggle World Pulse"></button>
              </div>

              <div id="sd_world_controls" style="display:flex;flex-direction:column;gap:8px;">
              <div class="sd-row">
                <span class="sd-label" style="flex:none;">Pace</span>
                <div class="sd-seg" id="sd_interval_seg">
                  <button type="button" class="sd-seg-btn" data-pace="auto">🎲 Auto</button>
                  ${[2, 3, 4, 5, 6].map((n) => `<button type="button" class="sd-seg-btn" data-interval="${n}">${n}</button>`).join('')}
                  <button type="button" class="sd-seg-btn" data-pace="off">Off</button>
                </div>
              </div>

              <div class="sd-row">
                <div>
                  <div class="sd-mini-title" style="font-size:11px;">Bedroom / Quiet Mode</div>
                  <div class="sd-sub">Blocks ALL calls, texts, knocks & NPCs during bedroom/intimate scenes.</div>
                </div>
                <button type="button" class="sd-switch" id="sd_quiet_switch" data-act="toggleQuietGuard" aria-label="Toggle Bedroom Quiet Mode"></button>
              </div>

              <div class="sd-clock-box">
                <div class="sd-row">
                  <span class="sd-sub" id="sd_clock_txt" style="color:#ffffff !important;font-weight:700;">Auto dice ready</span>
                  <span class="sd-scene-tag" id="sd_scene_tag">Neutral</span>
                </div>
                <div class="sd-beat-grid">
                  ${PULSE_META.map((p) => `
                    <button type="button" class="sd-pulse-chip" data-force-kind="${p.id}" title="Optional: override next dice roll with ${esc(p.label)}">
                      <span class="sd-b-head">
                        <span class="sd-b-top">${esc(p.short)}</span>
                        <span class="sd-b-pct" data-pct-for="${p.id}">25%</span>
                      </span>
                      <span class="sd-b-sub">${esc(p.hint)}</span>
                    </button>
                  `).join('')}
                </div>
                <div class="sd-row">
                  <span class="sd-sub" id="sd_dice_hint" style="font-size:9.5px;">Automatic — tap a card only to override.</span>
                  <button type="button" class="sd-action-btn" id="sd_force_btn" data-act="forcePulse">Roll Now</button>
                </div>
              </div>

              <div style="display:flex;flex-direction:column;gap:6px;margin-top:2px;">
                <div class="sd-row">
                  <div style="display:flex;align-items:center;gap:5px;min-width:0;">
                    <span class="sd-label">Recurring NPCs</span>
                    <span class="sd-chat-scope" id="sd_chat_scope">This chat</span>
                  </div>
                </div>
                <div class="sd-row-wrap" style="justify-content:flex-start;">
                  <button type="button" class="sd-ghost-btn" id="sd_autodetect_btn" data-act="toggleAutoDetect">Auto-Read: On</button>
                  <button type="button" class="sd-ghost-btn" id="sd_cast_include_btn" data-act="toggleIncludeCast">Roster: On</button>
                  <button type="button" class="sd-ghost-btn" id="sd_npc_list_btn" data-act="toggleNpcList">List (0)</button>
                  <button type="button" class="sd-ghost-btn" id="sd_cast_toggle_btn" data-act="toggleCastForm">+ Add</button>
                </div>

                <!-- Inline Editable NPC List Panel -->
                <div class="sd-npc-panel" id="sd_npc_panel">
                  <div class="sd-row">
                    <span class="sd-label" style="color:#f4f4f5 !important;">Scanned & Pinned NPCs</span>
                    <div style="display:flex;align-items:center;gap:5px;">
                      <button type="button" class="sd-ghost-btn" id="sd_rescan_btn" data-act="rescanNpcs">Rescan</button>
                      <button type="button" class="sd-ghost-btn off" data-act="toggleNpcList">Close</button>
                    </div>
                  </div>
                  <div class="sd-npc-list-meta" id="sd_npc_scan_meta">Not scanned yet — send 1 reply in this chat.</div>
                  <div id="sd_npc_list_rows" style="display:flex;flex-direction:column;gap:6px;"></div>
                  <div class="sd-dismissed-box sd-hidden" id="sd_dismissed_box">
                    <div class="sd-row">
                      <span class="sd-label" style="font-size:8.5px;">Hidden Auto-Scans</span>
                      <button type="button" class="sd-ghost-btn off" data-act="resetDismissed">Restore all</button>
                    </div>
                    <div class="sd-row-wrap" id="sd_dismissed_chips"></div>
                  </div>
                </div>

                <!-- Add New NPC Form -->
                <div class="sd-form" id="sd_cast_form">
                  <div class="sd-row" style="gap:5px;">
                    <input type="text" class="sd-input" id="sd_cast_name" maxlength="28" placeholder="Name (e.g. Soap, Price)" style="flex:1;" />
                    <select class="sd-input" id="sd_cast_status" style="width:102px;flex:none;padding:6px;">
                      <option value="offscreen">Off-Screen</option>
                      <option value="active">In Play</option>
                      <option value="muted">Muted</option>
                    </select>
                  </div>
                  <input type="text" class="sd-input" id="sd_cast_tie" maxlength="120" placeholder="Relationship / vibe (e.g. dry coworker, ribs them)" />
                  <div class="sd-row" style="gap:5px;">
                    <button type="button" class="sd-action-btn on" style="flex:1;" data-act="saveCast">Save to This Chat</button>
                    <button type="button" class="sd-ghost-btn" data-act="toggleCastForm">Cancel</button>
                  </div>
                </div>

                <div class="sd-row-wrap" id="sd_cast_chips"></div>
              </div>
              </div>
            </div>
          </div>

          <div class="sd-elbow l2r"></div>

          <!-- 02: DIRECTOR DIALS (RIGHT) -->
          <div class="sd-sec side-right" id="sd_sec_dials">
            <i class="sd-node"></i>
            <button type="button" class="sd-sec-head" data-sec="dials">
              <span class="sd-plus">${PLUS_SVG}</span>
              <span class="sd-sec-pill sd-hidden" id="sd_dials_pill">0</span>
              <span class="sd-sec-titles">
                <span class="sd-sec-title">Director Dials</span>
                <span class="sd-sec-sub">world · pacing · templates · whisper</span>
              </span>
              <span class="sd-num">02</span>
            </button>
            <div class="sd-sec-body">
              <span class="sd-label">Living World (One-Turn)</span>
              <div class="sd-grid">
                ${WORLD_DIALS.map((d) => `
                  <button type="button" class="sd-dial" data-dial="${d.id}">
                    <span class="sd-dial-top"><span>${d.icon}</span><span>${esc(d.label)}</span></span>
                    <span class="sd-dial-desc">${esc(d.desc)}</span>
                  </button>
                `).join('')}
              </div>

              <span class="sd-label" style="margin-top:2px;">Pacing & Tone</span>
              <div class="sd-grid">
                ${PACING_DIALS.map((d) => `
                  <button type="button" class="sd-dial" data-dial="${d.id}">
                    <span class="sd-dial-top"><span>${d.icon}</span><span>${esc(d.label)}</span></span>
                    <span class="sd-dial-desc">${esc(d.desc)}</span>
                  </button>
                `).join('')}
              </div>

              <div class="sd-row" style="margin-top:2px;">
                <span class="sd-label">My Templates</span>
                <button type="button" class="sd-ghost-btn" id="sd_new_toggle" data-act="toggleNewForm">+ New</button>
              </div>
              <div class="sd-form" id="sd_new_form">
                <div class="sd-row" style="gap:5px;">
                  <input type="text" class="sd-input sd-icon-inp" id="sd_new_icon" maxlength="4" value="✨" aria-label="Icon" />
                  <input type="text" class="sd-input" id="sd_new_label" maxlength="32" placeholder="Label (e.g. No Time-Skip)" />
                </div>
                <input type="text" class="sd-input" id="sd_new_inst" maxlength="320" placeholder="Hidden OOC instruction to inject…" />
                <div class="sd-row" style="gap:5px;">
                  <button type="button" class="sd-action-btn on" style="flex:1;" data-act="saveCustomDial">Save</button>
                  <button type="button" class="sd-ghost-btn" data-act="toggleNewForm">Cancel</button>
                </div>
              </div>
              <div class="sd-grid" id="sd_custom_grid"></div>

              <span class="sd-label" style="margin-top:2px;">Secret Whisper</span>
              <input type="text" class="sd-input" id="sd_whisper" maxlength="280" placeholder="One-line stage direction for next reply…" />

              <div class="sd-row" style="gap:5px;">
                <div class="sd-seg">
                  <button type="button" class="sd-seg-btn" data-mode="once">One-Turn</button>
                  <button type="button" class="sd-seg-btn" data-mode="sticky">Sticky</button>
                </div>
                <button type="button" class="sd-ghost-btn" id="sd_clear_btn" data-act="clear">Clear</button>
              </div>
            </div>
          </div>

          <div class="sd-elbow r2l"></div>

          <!-- 03: ANTI-SLOP SHIELD (LEFT) -->
          <div class="sd-sec side-left" id="sd_sec_antislop">
            <i class="sd-node"></i>
            <button type="button" class="sd-sec-head" data-sec="antislop">
              <span class="sd-num">03</span>
              <span class="sd-sec-titles">
                <span class="sd-sec-title">Anti-Slop</span>
                <span class="sd-sec-sub">persistent shield · custom bans</span>
              </span>
              <span class="sd-sec-pill sd-hidden" id="sd_slop_pill">ON</span>
              <span class="sd-plus">${PLUS_SVG}</span>
            </button>
            <div class="sd-sec-body">
              <div class="sd-row">
                <div>
                  <div class="sd-mini-title">Anti-Slop Shield</div>
                  <div class="sd-sub">Stays active even after one-turn dials reset.</div>
                </div>
                <button type="button" class="sd-switch" id="sd_slop_switch" data-act="toggleSlop" aria-label="Toggle Anti-Slop Shield"></button>
              </div>

              <div class="sd-seg">
                <button type="button" class="sd-seg-btn" data-level="light">Light</button>
                <button type="button" class="sd-seg-btn" data-level="strict">Strict</button>
                <button type="button" class="sd-seg-btn" data-level="custom">Custom</button>
              </div>
              <p class="sd-sub" id="sd_slop_desc"></p>

              <span class="sd-label" style="margin-top:2px;">Custom Banned Words</span>
              <div class="sd-row" style="gap:5px;">
                <input type="text" class="sd-input" id="sd_ban_input" maxlength="80" placeholder="e.g. ministrations, predatory…" />
                <button type="button" class="sd-action-btn" data-act="addBan">Add</button>
              </div>
              <div class="sd-row-wrap" id="sd_ban_chips"></div>
              <div id="sd_suggest_wrap" style="display:flex;flex-direction:column;gap:4px;">
                <span class="sd-label">Quick Add</span>
                <div class="sd-row-wrap" id="sd_suggest_chips"></div>
              </div>
            </div>
          </div>

          <button type="button" class="sd-preview-toggle sd-hidden" id="sd_preview_toggle" data-act="togglePreview">Show Prompt Preview</button>
          <div class="sd-preview sd-hidden" id="sd_preview"></div>
          <div class="sd-tail"></div>
        </div>
      </div>

      <div class="sd-footer">
        <div class="sd-footer-bar">
          <button type="button" class="sd-footer-status" id="sd_footer_status" data-act="footerJump">DICE: AUTO</button>
          <button type="button" class="sd-footer-btn" id="sd_footer_btn" data-act="footerAction">HIDE ↑</button>
        </div>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const dropdownEl = overlay.querySelector('#sd_dropdown');
  const warnEl = overlay.querySelector('#sd_warn');
  const secPulseEl = overlay.querySelector('#sd_sec_pulse');
  const secDialsEl = overlay.querySelector('#sd_sec_dials');
  const secSlopEl = overlay.querySelector('#sd_sec_antislop');

  const pulseSubEl = overlay.querySelector('#sd_pulse_sub');
  const pulsePillEl = overlay.querySelector('#sd_pulse_pill');
  const worldSwitchEl = overlay.querySelector('#sd_world_switch');
  const worldControlsEl = overlay.querySelector('#sd_world_controls');
  const quietSwitchEl = overlay.querySelector('#sd_quiet_switch');
  const clockTxtEl = overlay.querySelector('#sd_clock_txt');
  const sceneTagEl = overlay.querySelector('#sd_scene_tag');
  const diceHintEl = overlay.querySelector('#sd_dice_hint');
  const forceBtnEl = overlay.querySelector('#sd_force_btn');
  const chatScopeEl = overlay.querySelector('#sd_chat_scope');
  const autoDetectBtn = overlay.querySelector('#sd_autodetect_btn');
  const castIncludeBtn = overlay.querySelector('#sd_cast_include_btn');
  const npcListBtn = overlay.querySelector('#sd_npc_list_btn');
  const castToggleBtn = overlay.querySelector('#sd_cast_toggle_btn');
  const npcPanelEl = overlay.querySelector('#sd_npc_panel');
  const npcScanMetaEl = overlay.querySelector('#sd_npc_scan_meta');
  const npcListRowsEl = overlay.querySelector('#sd_npc_list_rows');
  const rescanBtnEl = overlay.querySelector('#sd_rescan_btn');
  const dismissedBoxEl = overlay.querySelector('#sd_dismissed_box');
  const dismissedChipsEl = overlay.querySelector('#sd_dismissed_chips');
  const castFormEl = overlay.querySelector('#sd_cast_form');
  const castNameEl = overlay.querySelector('#sd_cast_name');
  const castStatusEl = overlay.querySelector('#sd_cast_status');
  const castTieEl = overlay.querySelector('#sd_cast_tie');
  const castChipsEl = overlay.querySelector('#sd_cast_chips');

  const dialsPillEl = overlay.querySelector('#sd_dials_pill');
  const newToggleBtn = overlay.querySelector('#sd_new_toggle');
  const newFormEl = overlay.querySelector('#sd_new_form');
  const newIconEl = overlay.querySelector('#sd_new_icon');
  const newLabelEl = overlay.querySelector('#sd_new_label');
  const newInstEl = overlay.querySelector('#sd_new_inst');
  const customGridEl = overlay.querySelector('#sd_custom_grid');
  const whisperEl = overlay.querySelector('#sd_whisper');
  const clearBtnEl = overlay.querySelector('#sd_clear_btn');

  const slopPillEl = overlay.querySelector('#sd_slop_pill');
  const slopSwitchEl = overlay.querySelector('#sd_slop_switch');
  const slopDescEl = overlay.querySelector('#sd_slop_desc');
  const banInputEl = overlay.querySelector('#sd_ban_input');
  const banChipsEl = overlay.querySelector('#sd_ban_chips');
  const suggestChipsEl = overlay.querySelector('#sd_suggest_chips');

  const previewToggleEl = overlay.querySelector('#sd_preview_toggle');
  const previewEl = overlay.querySelector('#sd_preview');
  const footerStatusEl = overlay.querySelector('#sd_footer_status');
  const footerBtnEl = overlay.querySelector('#sd_footer_btn');

  let warnMsg = '';

  function placeDropdown() {
    const vvH = window.visualViewport ? window.visualViewport.height : window.innerHeight;
    let top = 54;
    if (topBtn.isConnected) {
      const r = topBtn.getBoundingClientRect();
      if (r.bottom > 0 && r.bottom < vvH * 0.4) top = Math.round(r.bottom + 8);
    } else {
      const bar = document.getElementById('top-bar') || document.getElementById('top-settings-holder');
      if (bar) {
        const br = bar.getBoundingClientRect();
        if (br.bottom > 0 && br.bottom < vvH * 0.4) top = Math.round(br.bottom + 6);
      }
    }
    top = Math.max(44, Math.min(vvH - 180, top));
    dropdownEl.style.top = `${top}px`;
    dropdownEl.style.right = '10px';
    dropdownEl.style.maxHeight = `${Math.max(200, Math.round(vvH - top - 14))}px`;
  }

  function armedCount(st) {
    return st.activeDials.length + (st.whisper.trim() ? 1 : 0);
  }

  function syncWarnUI() {
    if (warnMsg) {
      warnEl.textContent = warnMsg;
      warnEl.classList.add('show');
    } else {
      warnEl.textContent = '';
      warnEl.classList.remove('show');
    }
  }

  function syncAll() {
    const c = getStContext();
    const st = ensureStore(c);
    const ck = getCurrentChatKey(c);
    const lw = st.livingWorld;
    const tracker = getTracker(ck);
    const ps = computePulseStatus(st, ck);
    const cast = ck ? getCombinedCast(lw, ck) : [];
    const dismissedNames = ck && Array.isArray(lw.dismissedByChat[ck]) ? lw.dismissedByChat[ck] : [];
    const preview = buildPreviewText(st, ck);
    const n = armedCount(st);

    if (extShowTopChk) extShowTopChk.checked = Boolean(st.showTopBarIcon);
    if (extStatusEl) {
      const parts = [
        lw.worldEnabled ? (lw.autoPulse ? 'World: Auto' : 'World: Manual') : 'World: Off',
        `${cast.length} NPC${cast.length === 1 ? '' : 's'}`,
        st.antiSlop.enabled ? `Anti-Slop: ${st.antiSlop.level}` : 'Anti-Slop: Off',
      ];
      extStatusEl.textContent = `v${EXT_VERSION} · ${parts.join(' · ')}`;
    }

    syncWarnUI();

    // Top-bar badge
    const activeAnything = (lw.worldEnabled && lw.autoPulse) || st.antiSlop.enabled;
    const nextKey = n > 0 ? `b:${n}` : ps.forcePulse ? 'b:!' : activeAnything ? 'd' : '';
    if (nextKey !== lastBadgeKey) {
      lastBadgeKey = nextKey;
      if (nextKey.startsWith('b:')) {
        tbBadgeEl.textContent = nextKey.slice(2);
        tbBadgeEl.classList.remove('sd-tb-hidden');
        tbDotEl.classList.add('sd-tb-hidden');
      } else if (nextKey === 'd') {
        tbBadgeEl.classList.add('sd-tb-hidden');
        tbDotEl.classList.remove('sd-tb-hidden');
      } else {
        tbBadgeEl.classList.add('sd-tb-hidden');
        tbDotEl.classList.add('sd-tb-hidden');
      }
    }
    topBtn.classList.toggle('open', isOpen);
    topBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');

    // Sections
    secPulseEl.classList.toggle('open', openSections.has('pulse'));
    secDialsEl.classList.toggle('open', openSections.has('dials'));
    secSlopEl.classList.toggle('open', openSections.has('antislop'));
    secPulseEl.classList.toggle('active', lw.worldEnabled && (lw.autoPulse || ps.forcePulse));
    secDialsEl.classList.toggle('active', n > 0);
    secSlopEl.classList.toggle('active', st.antiSlop.enabled);

    // 01: World Pulse
    worldSwitchEl.classList.toggle('on', lw.worldEnabled);
    worldControlsEl.classList.toggle('sd-dimmed', !lw.worldEnabled);
    quietSwitchEl.classList.toggle('on', lw.quietGuard);

    const activeNpcCount = cast.filter((m) => m.status !== 'muted').length;
    if (!lw.worldEnabled) pulsePillEl.textContent = 'OFF';
    else if (ps.forcePulse) pulsePillEl.textContent = '1X';
    else if (!lw.autoPulse) pulsePillEl.textContent = 'MANUAL';
    else if (ps.heldByQuiet) pulsePillEl.textContent = 'HOLD';
    else if (lw.intervalMode === 'auto') pulsePillEl.textContent = ps.nextChancePct === 0 ? 'COOL' : `${ps.nextChancePct}%`;
    else pulsePillEl.textContent = `${ps.turnCount}/${lw.interval}`;

    pulseSubEl.textContent = !lw.worldEnabled
      ? 'disabled — no beats or cast'
      : ps.heldByQuiet
        ? 'bedroom mode · no interruptions'
        : lw.autoPulse
          ? `${activeNpcCount} NPC · ${lw.intervalMode === 'auto' ? 'smart dice' : `every ${lw.interval} replies`}`
          : `${activeNpcCount} NPC · manual roll only`;

    overlay.querySelectorAll('[data-pace]').forEach((b) => {
      const p = b.dataset.pace;
      b.classList.toggle('on', p === 'off' ? !lw.autoPulse : lw.autoPulse && lw.intervalMode === 'auto');
    });
    overlay.querySelectorAll('[data-interval]').forEach((b) => {
      b.classList.toggle('on', lw.autoPulse && lw.intervalMode === 'fixed' && Number(b.dataset.interval) === lw.interval);
    });

    if (ps.forcePulse) {
      const label = ps.forcedKind ? PULSE_NAME[ps.forcedKind] || 'Dice Roll' : 'Random Dice Roll';
      clockTxtEl.textContent = `Override next reply: ${label}`;
    } else if (!lw.autoPulse) {
      clockTxtEl.textContent = 'Auto dice off';
    } else if (ps.heldByQuiet) {
      clockTxtEl.textContent = 'Paused — private / bedroom scene';
    } else if (lw.intervalMode === 'auto') {
      const lastBit = ps.lastPulseKind ? ` · Last: ${PULSE_NAME[ps.lastPulseKind]}` : '';
      clockTxtEl.textContent = ps.nextChancePct === 0 ? `Cooldown — skips next reply${lastBit}` : `Next reply: ~${ps.nextChancePct}% chance to roll${lastBit}`;
    } else {
      const lastBit = ps.lastPulseKind ? ` · Last: ${PULSE_NAME[ps.lastPulseKind]}` : '';
      clockTxtEl.textContent = `Rolls in ${ps.turnsLeft} ${ps.turnsLeft === 1 ? 'reply' : 'replies'}${lastBit}`;
    }

    const mode = ps.lastSceneMode || 'neutral';
    sceneTagEl.textContent = SCENE_LABELS[mode] || 'Neutral';
    sceneTagEl.className = `sd-scene-tag${mode !== 'neutral' ? ` ${mode}` : ''}`;

    const pctMap = ps.dicePct || {};
    overlay.querySelectorAll('[data-force-kind]').forEach((b) => {
      const k = b.dataset.forceKind;
      const isForced = ps.forcePulse && ps.forcedKind === k;
      b.classList.toggle('forced', isForced);
      b.classList.toggle('held', !isForced && Boolean(ps.heldByQuiet));
      const pctEl = b.querySelector(`[data-pct-for="${k}"]`);
      if (pctEl) pctEl.textContent = isForced ? 'NEXT' : ps.heldByQuiet ? 'HOLD' : `${pctMap[k] ?? 25}%`;
    });

    forceBtnEl.classList.toggle('on', ps.forcePulse);
    forceBtnEl.textContent = ps.forcePulse ? (ps.forcedKind ? 'Override ✓' : 'Rolling ✓') : 'Roll Now';
    diceHintEl.textContent = ps.heldByQuiet
      ? 'Quiet Mode holds auto beats; tap only to force.'
      : 'Automatic — tap a card only to override.';

    const chatLabel = getCurrentChatLabel(c) || (ck && lw.chatMeta[ck]?.label) || '';
    chatScopeEl.textContent = !ck ? 'No chat open' : chatLabel ? `This chat · ${chatLabel}` : 'This chat only';

    autoDetectBtn.textContent = lw.autoDetectNpcs ? 'Auto-Read: On' : 'Auto-Read: Off';
    autoDetectBtn.classList.toggle('off', !lw.autoDetectNpcs);
    castIncludeBtn.textContent = lw.includeCast ? 'Roster: On' : 'Roster: Off';
    castIncludeBtn.classList.toggle('off', !lw.includeCast);
    castToggleBtn.textContent = showCastForm ? 'Close' : '+ Add';
    castFormEl.classList.toggle('open', showCastForm);

    // NPC List Panel
    npcListBtn.textContent = `List (${cast.length})`;
    npcListBtn.classList.toggle('on', showNpcList);
    npcPanelEl.classList.toggle('open', showNpcList);

    if (showNpcList) {
      rescanBtnEl.style.opacity = ck ? '1' : '0.5';
      const quietHint = ps.heldByQuiet ? ' · Quiet Mode holding in scene.' : '';
      if (rescanNote) {
        npcScanMetaEl.textContent = `${rescanNote}${quietHint}`;
      } else if (!ck) {
        npcScanMetaEl.textContent = 'Open a chat to scan or pin recurring NPCs.';
      } else if (tracker.lastScanAt) {
        const autoCount = cast.filter((m) => m.source === 'auto').length;
        const pinCount = cast.filter((m) => m.source !== 'auto').length;
        const skipParts = [];
        if (tracker.lastMainChar) skipParts.push(`{{char}}: ${tracker.lastMainChar}`);
        if (tracker.lastMainUser) skipParts.push(`{{user}}: ${tracker.lastMainUser}`);
        const skipNote = skipParts.length ? ` · skipped ${skipParts.join(', ')}` : '';
        npcScanMetaEl.textContent =
          `Last scan ${formatAgo(tracker.lastScanAt)} (${tracker.lastScanMsgCount} msgs${tracker.lastScanChars ? `, ${tracker.lastScanChars >= 1000 ? (tracker.lastScanChars / 1000).toFixed(1) + 'k' : tracker.lastScanChars}ch` : ''}) · ${autoCount} auto, ${pinCount} pinned${skipNote}${quietHint}`;
      } else {
        const autoCount = cast.filter((m) => m.source === 'auto').length;
        const pinCount = cast.filter((m) => m.source !== 'auto').length;
        npcScanMetaEl.textContent = `${autoCount} auto, ${pinCount} pinned · tap Rescan to read this chat${quietHint}`;
      }

      if (!cast.length) {
        npcListRowsEl.innerHTML = `<span class="sd-sub">Nothing scanned or added in this chat yet. Tap <b>Rescan</b> or <b>+ Add</b>.</span>`;
      } else {
        npcListRowsEl.innerHTML = cast
          .map((m) => {
            const isAuto = m.source === 'auto';
            const badge = isAuto ? `<span class="sd-auto-tag">AUTO</span>` : `<span class="sd-pin-tag">PINNED</span>`;
            const stLabel = m.status === 'active' ? 'In Play' : m.status === 'offscreen' ? 'Off' : 'Muted';

            if (editingCastId === m.id) {
              return `
                <div class="sd-npc-card editing" data-npc-card="${esc(m.id)}" style="gap:6px;">
                  <div class="sd-row">
                    <span class="sd-label" style="color:#f4f4f5 !important;">${isAuto ? 'Fix & Pin NPC' : 'Edit NPC'}</span>
                    ${badge}
                  </div>
                  <input type="text" class="sd-input" id="sd_edit_name" maxlength="28" value="${esc(m.name)}" placeholder="Name" />
                  <div class="sd-row" style="gap:6px;">
                    <select class="sd-input" id="sd_edit_status" style="flex:1;padding:6px 8px;">
                      <option value="active"${m.status === 'active' ? ' selected' : ''}>In Play</option>
                      <option value="offscreen"${m.status === 'offscreen' ? ' selected' : ''}>Off-Screen</option>
                      <option value="muted"${m.status === 'muted' ? ' selected' : ''}>Muted</option>
                    </select>
                    <button type="button" class="sd-action-btn on" data-save-edit="${esc(m.id)}">${isAuto ? 'Save & Pin' : 'Save'}</button>
                    <button type="button" class="sd-ghost-btn off" data-act="cancelEditCast">Cancel</button>
                  </div>
                  <input type="text" class="sd-input" id="sd_edit_tie" maxlength="120" value="${esc(m.tie || '')}" placeholder="Optional note (blank = uses chat & lorebook)" />
                  ${isAuto && m.evidence ? `<div class="sd-npc-snippet">Found in: "${esc(m.evidence)}"</div>` : ''}
                </div>
              `;
            }

            let detailHtml = '';
            if (m.tie) {
              detailHtml += `<div class="sd-npc-detail">${esc(m.tie)}</div>`;
            } else if (isAuto) {
              const hitsTxt = m.hits > 1 ? ` · ${m.hits}×` : '';
              const cueTxt = m.cue ? m.cue : 'detected in chat';
              detailHtml += `<div class="sd-npc-detail">Why: ${esc(cueTxt)}${hitsTxt} (no tie saved — tap Edit)</div>`;
            } else {
              detailHtml += `<div class="sd-npc-detail" style="opacity:0.6;">No relationship note — tap Edit to add one.</div>`;
            }
            if (isAuto && m.evidence) {
              detailHtml += `<div class="sd-npc-snippet">"${esc(m.evidence)}"</div>`;
            }

            return `
              <div class="sd-npc-card" data-npc-card="${esc(m.id)}">
                <div class="sd-npc-card-top">
                  <div class="sd-npc-card-id">
                    <span class="sd-npc-name">${esc(m.name)}</span>
                    ${badge}
                    <button type="button" class="sd-npc-status-pill ${m.status}" data-cycle-cast="${esc(m.id)}" title="Tap to cycle In Play / Off / Muted">${stLabel}</button>
                  </div>
                  <div class="sd-npc-actions">
                    <button type="button" class="sd-ghost-btn" data-edit-cast="${esc(m.id)}">Edit</button>
                    <button type="button" class="sd-ghost-btn danger" data-del-cast="${esc(m.id)}" title="${isAuto ? 'Hide wrong auto-scan' : 'Remove NPC'}">${isAuto ? 'Hide' : 'Del'}</button>
                  </div>
                </div>
                ${detailHtml}
              </div>
            `;
          })
          .join('');
      }

      if (dismissedNames.length > 0) {
        dismissedBoxEl.classList.remove('sd-hidden');
        dismissedChipsEl.innerHTML = dismissedNames
          .map((nm) => `<button type="button" class="sd-chip suggest" data-restore-one="${esc(nm)}" title="Restore ${esc(nm)}">+ ${esc(nm)}</button>`)
          .join('');
      } else {
        dismissedBoxEl.classList.add('sd-hidden');
        dismissedChipsEl.innerHTML = '';
      }
    }

    if (showNpcList) {
      castChipsEl.classList.add('sd-hidden');
    } else {
      castChipsEl.classList.remove('sd-hidden');
      if (!cast.length) {
        const hiddenHint = dismissedNames.length > 0 ? ` (${dismissedNames.length} hidden in List)` : '';
        castChipsEl.innerHTML = `<span class="sd-sub">${
          !ck
            ? 'Open a chat to auto-scan or pin NPCs.'
            : lw.autoDetectNpcs
              ? `Auto-Read scans this chat as you play${hiddenHint}. Tap <b>List</b> to inspect or <b>+ Add</b> to pin.`
              : `No NPCs saved yet${hiddenHint}. Tap <b>+ Add</b> to pin one here.`
        }</span>`;
      } else {
        castChipsEl.innerHTML = cast
          .map((m) => {
            const stLabel = m.status === 'active' ? 'In Play' : m.status === 'offscreen' ? 'Off' : 'Muted';
            const autoTag = m.source === 'auto' ? `<span class="sd-auto-tag">AUTO</span>` : '';
            const tip = m.source === 'auto'
              ? `${m.name} (${m.cue || 'auto-read'}) — tap to cycle or open List to edit`
              : `${m.tie || m.name} — tap to cycle In Play / Off / Muted`;
            return `
              <span class="sd-cast-chip ${m.status}" role="button" tabindex="0" data-cycle-cast="${esc(m.id)}" title="${esc(tip)}">
                <span>${esc(m.name)}</span>
                ${autoTag}
                <span class="sd-cast-state">${stLabel}</span>
                <button type="button" class="sd-x" data-del-cast="${esc(m.id)}" title="Remove from this chat">×</button>
              </span>
            `;
          })
          .join('');
      }
    }

    // 02: Director Dials
    dialsPillEl.classList.toggle('sd-hidden', n <= 0);
    dialsPillEl.textContent = st.sticky ? `${n} LOCK` : String(n);
    newFormEl.classList.toggle('open', showNewForm);
    newToggleBtn.textContent = showNewForm ? 'Close' : '+ New';

    const customs = Array.isArray(st.customDials) ? st.customDials : [];
    customGridEl.classList.toggle('sd-hidden', !customs.length);
    customGridEl.innerHTML = customs
      .map(
        (d) => `
        <div class="sd-dial is-custom${st.activeDials.includes(d.id) ? ' on' : ''}" role="button" tabindex="0" data-dial="${esc(d.id)}">
          <button type="button" class="sd-dial-del" data-del-custom="${esc(d.id)}" title="Delete template">×</button>
          <span class="sd-dial-top"><span>${esc(d.icon || '✨')}</span><span>${esc(d.label)}</span></span>
          <span class="sd-dial-desc">${esc(d.instruction)}</span>
        </div>
      `,
      )
      .join('');

    overlay.querySelectorAll('[data-dial]').forEach((b) => {
      b.classList.toggle('on', st.activeDials.includes(b.dataset.dial));
    });
    overlay.querySelectorAll('[data-mode]').forEach((b) => {
      b.classList.toggle('on', b.dataset.mode === (st.sticky ? 'sticky' : 'once'));
    });
    if (document.activeElement !== whisperEl) whisperEl.value = st.whisper;
    clearBtnEl.disabled = n === 0 && !ps.forcePulse;

    // 03: Anti-Slop
    const cfg = st.antiSlop;
    slopPillEl.classList.toggle('sd-hidden', !cfg.enabled);
    slopPillEl.textContent = cfg.level.toUpperCase();
    slopSwitchEl.classList.toggle('on', cfg.enabled);
    overlay.querySelectorAll('[data-level]').forEach((b) => {
      b.classList.toggle('on', b.dataset.level === cfg.level);
    });
    slopDescEl.textContent =
      cfg.level === 'strict'
        ? 'Blocks clichés plus stock body-language tags (growled, purred, predatory, eyes darkened, ministrations).'
        : cfg.level === 'custom'
          ? 'Only enforces your custom banned phrases list below.'
          : 'Blocks common AI clichés (smell of ozone, white knuckles, breath hitched, not X but Y).';

    banChipsEl.innerHTML = cfg.customBans.length
      ? cfg.customBans
          .map((w, i) => `<button type="button" class="sd-chip" data-rm-ban="${i}" title="Remove">${esc(w)} ×</button>`)
          .join('')
      : `<span class="sd-sub">No custom bans yet.</span>`;

    const lowerSet = new Set(cfg.customBans.map((x) => x.toLowerCase()));
    const remaining = QUICK_BAN_SUGGESTIONS.filter((s) => !lowerSet.has(s.toLowerCase()));
    const suggestWrap = overlay.querySelector('#sd_suggest_wrap');
    if (suggestWrap) suggestWrap.classList.toggle('sd-hidden', !remaining.length);
    suggestChipsEl.innerHTML = remaining
      .map((s) => `<button type="button" class="sd-chip suggest" data-add-suggest="${esc(s)}">+ ${esc(s)}</button>`)
      .join('');

    // Preview + Footer
    const hasPreview = Boolean(preview.trim());
    previewToggleEl.classList.toggle('sd-hidden', !hasPreview);
    previewToggleEl.textContent = showPreview ? 'Hide Prompt Preview' : 'Show Prompt Preview';
    previewEl.classList.toggle('sd-hidden', !(hasPreview && showPreview));
    previewEl.textContent = preview;

    const parts = [];
    if (n > 0) parts.push(`${n} ARMED${st.sticky ? ' LOCK' : ''}`);
    if (ps.forcePulse) {
      parts.push(`OVERRIDE: ${(ps.forcedKind ? PULSE_NAME[ps.forcedKind] : 'DICE ROLL').toUpperCase()}`);
    } else if (!lw.worldEnabled) {
      parts.push('WORLD OFF');
    } else if (!lw.autoPulse) {
      parts.push('MANUAL');
    } else if (ps.heldByQuiet) {
      parts.push('BEDROOM · HOLD');
    } else if (lw.intervalMode === 'auto') {
      parts.push(`DICE: ${ps.nextChancePct === 0 ? 'COOL' : ps.nextChancePct + '%'} · ${(SCENE_LABELS[ps.lastSceneMode] || 'NEUTRAL').toUpperCase()}`);
    } else {
      parts.push(`ROLL ${ps.turnCount}/${lw.interval} · ${(SCENE_LABELS[ps.lastSceneMode] || 'NEUTRAL').toUpperCase()}`);
    }
    if (cfg.enabled) parts.push('SHIELD');

    footerStatusEl.textContent = parts.join(' · ');
    const canClear = n > 0 || ps.forcePulse;
    footerBtnEl.textContent = canClear ? 'CLEAR ↺' : 'HIDE ↑';
    footerBtnEl.title = canClear ? 'Clear armed dials & manual override' : 'Close dropdown';
  }

  uiSyncHook = syncAll;

  function openSheet() {
    const c = getStContext();
    const st = ensureStore(c);
    const ck = getCurrentChatKey(c);
    if (c && ck && Array.isArray(c.chat) && c.chat.length) {
      const tracker = getTracker(ck);
      const mode = detectSceneMode(normalizeStMessages(c.chat));
      tracker.lastSceneMode = mode;
      tracker.heldByQuiet = st.livingWorld.quietGuard && mode === 'quiet';
      if (st.livingWorld.autoDetectNpcs && !tracker.lastScanAt) {
        if (scanStChatForNpcs(st, ck, c, c.chat, tracker)) saveStore(c, ck);
      }
    }
    isOpen = true;
    placeDropdown();
    overlay.classList.add('open');
    syncAll();
  }

  function closeSheet() {
    isOpen = false;
    overlay.classList.remove('open');
    syncAll();
  }

  function mutateAndSync(fn) {
    const c = getStContext();
    if (!c) return;
    const st = ensureStore(c);
    const ck = getCurrentChatKey(c);
    fn(st, ck, c);
    if (ck) touchChatMeta(st, ck, getCurrentChatLabel(c));
    saveStore(c, ck);
    syncRestingPrompt(c);
    syncAll();
  }

  function addCustomBan() {
    const val = banInputEl.value.trim();
    if (!val) return;
    mutateAndSync((st) => {
      if (!st.antiSlop.customBans.some((x) => x.toLowerCase() === val.toLowerCase())) {
        banInputEl.value = '';
        st.antiSlop.customBans = [...st.antiSlop.customBans, val].slice(0, 60);
        st.antiSlop.enabled = true;
      }
    });
  }

  function submitCast() {
    const name = castNameEl.value.trim().slice(0, 28);
    if (!name) return;
    const tie = castTieEl.value.trim().slice(0, 120);
    const status =
      castStatusEl.value === 'active' || castStatusEl.value === 'muted'
        ? castStatusEl.value
        : 'offscreen';

    mutateAndSync((st, ck) => {
      if (!ck) {
        warnMsg = 'Open a chat first before pinning an NPC.';
        return;
      }
      warnMsg = '';
      const lw = st.livingWorld;
      const manual = Array.isArray(lw.castByChat[ck]) ? [...lw.castByChat[ck]] : [];
      const low = name.toLowerCase();
      const idx = manual.findIndex((m) => m.name.toLowerCase() === low);
      if (idx >= 0) {
        manual[idx] = { ...manual[idx], name, tie, status, source: 'manual', cue: '', evidence: '', statusLocked: true };
      } else {
        manual.push({
          id: `npc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name,
          tie,
          cue: '',
          evidence: '',
          hits: 0,
          status,
          source: 'manual',
          statusLocked: true,
        });
      }
      lw.castByChat[ck] = manual.slice(0, MAX_MANUAL_PER_CHAT);
      if (Array.isArray(lw.autoByChat[ck])) lw.autoByChat[ck] = lw.autoByChat[ck].filter((m) => m.name.toLowerCase() !== low);
      if (Array.isArray(lw.dismissedByChat[ck])) lw.dismissedByChat[ck] = lw.dismissedByChat[ck].filter((x) => x !== low);
      castNameEl.value = '';
      castTieEl.value = '';
      castStatusEl.value = 'offscreen';
      showCastForm = false;
    });
  }

  function submitEditCast(id) {
    const nameInput = overlay.querySelector('#sd_edit_name');
    const tieInput = overlay.querySelector('#sd_edit_tie');
    const statusInput = overlay.querySelector('#sd_edit_status');
    const newName = nameInput ? nameInput.value.trim().slice(0, 28) : '';
    if (!newName) {
      if (nameInput) nameInput.focus();
      return;
    }
    const newTie = tieInput ? tieInput.value.trim().slice(0, 120) : '';
    const newStatus =
      statusInput && (statusInput.value === 'active' || statusInput.value === 'muted')
        ? statusInput.value
        : 'offscreen';

    editingCastId = null;
    rescanNote = '';
    mutateAndSync((st, ck) => {
      if (!ck) return;
      const lw = st.livingWorld;
      const manual = Array.isArray(lw.castByChat[ck]) ? [...lw.castByChat[ck]] : [];
      const auto = Array.isArray(lw.autoByChat[ck]) ? [...lw.autoByChat[ck]] : [];
      const mIdx = manual.findIndex((m) => m.id === id);
      const aIdx = mIdx < 0 ? auto.findIndex((m) => m.id === id) : -1;
      if (mIdx < 0 && aIdx < 0) return;

      const newLow = newName.toLowerCase();
      if (mIdx >= 0) {
        const updated = { ...manual[mIdx], name: newName, tie: newTie, status: newStatus, source: 'manual', statusLocked: true };
        const filtered = manual.filter((m, idx) => idx === mIdx || m.name.toLowerCase() !== newLow);
        const pos = filtered.findIndex((m) => m.id === id);
        if (pos >= 0) filtered[pos] = updated;
        else filtered.push(updated);
        lw.castByChat[ck] = filtered.slice(0, MAX_MANUAL_PER_CHAT);
        lw.autoByChat[ck] = auto.filter((m) => m.name.toLowerCase() !== newLow);
      } else {
        const oldEntry = auto[aIdx];
        const oldLow = oldEntry.name.toLowerCase();
        lw.autoByChat[ck] = auto.filter((m, idx) => idx !== aIdx && m.name.toLowerCase() !== newLow);
        if (oldLow !== newLow) {
          const dis = new Set(Array.isArray(lw.dismissedByChat[ck]) ? lw.dismissedByChat[ck] : []);
          dis.add(oldLow);
          lw.dismissedByChat[ck] = Array.from(dis).slice(0, 60);
        }
        const existingManualIdx = manual.findIndex((m) => m.name.toLowerCase() === newLow);
        const promoted = {
          id: existingManualIdx >= 0
            ? manual[existingManualIdx].id
            : `npc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: newName,
          tie: newTie,
          cue: '',
          evidence: '',
          hits: oldEntry.hits || 0,
          status: newStatus,
          source: 'manual',
          statusLocked: true,
        };
        if (existingManualIdx >= 0) manual[existingManualIdx] = promoted;
        else manual.push(promoted);
        lw.castByChat[ck] = manual.slice(0, MAX_MANUAL_PER_CHAT);
      }
      if (Array.isArray(lw.dismissedByChat[ck])) {
        lw.dismissedByChat[ck] = lw.dismissedByChat[ck].filter((x) => x !== newLow);
      }
    });
  }

  // Top-bar & Extensions Panel listeners
  topBtn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (isOpen) closeSheet();
    else openSheet();
  });

  extOpenBtn?.addEventListener('click', (e) => {
    e.preventDefault();
    openSheet();
  });

  extShowTopChk?.addEventListener('change', () => {
    mutateAndSync((st) => {
      st.showTopBarIcon = Boolean(extShowTopChk.checked);
    });
    placeTopBarBtn();
  });

  // Overlay click delegation
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) { closeSheet(); return; }
    const target = e.target;

    const secBtn = target?.closest?.('[data-sec]');
    if (secBtn) {
      const sec = secBtn.dataset.sec;
      if (openSections.has(sec)) openSections.delete(sec);
      else openSections.add(sec);
      saveOpenSections();
      syncAll();
      return;
    }

    const paceBtn = target?.closest?.('[data-pace]');
    if (paceBtn) {
      mutateAndSync((st) => {
        if (paceBtn.dataset.pace === 'off') st.livingWorld.autoPulse = false;
        else {
          st.livingWorld.autoPulse = true;
          st.livingWorld.intervalMode = 'auto';
        }
      });
      return;
    }

    const intervalBtn = target?.closest?.('[data-interval]');
    if (intervalBtn) {
      const iv = Number(intervalBtn.dataset.interval);
      if (Number.isFinite(iv)) {
        mutateAndSync((st, ck) => {
          st.livingWorld.autoPulse = true;
          st.livingWorld.intervalMode = 'fixed';
          st.livingWorld.interval = clampInterval(iv);
          const t = getTracker(ck);
          if (t.turnCount >= st.livingWorld.interval) t.turnCount = st.livingWorld.interval - 1;
        });
      }
      return;
    }

    const forceKindBtn = target?.closest?.('[data-force-kind]');
    if (forceKindBtn) {
      const reqKind = forceKindBtn.dataset.forceKind || null;
      mutateAndSync((_st, ck) => {
        const t = getTracker(ck);
        if (t.forcePulse && (t.forcedKind || null) === reqKind) {
          t.forcePulse = false;
          t.forcedKind = null;
        } else {
          t.forcePulse = true;
          t.forcedKind = reqKind;
        }
      });
      return;
    }

    const saveEditBtn = target?.closest?.('[data-save-edit]');
    if (saveEditBtn) {
      e.stopPropagation();
      submitEditCast(saveEditBtn.dataset.saveEdit);
      return;
    }

    const editCastBtn = target?.closest?.('[data-edit-cast]');
    if (editCastBtn) {
      e.stopPropagation();
      const id = editCastBtn.dataset.editCast;
      editingCastId = editingCastId === id ? null : id;
      syncAll();
      if (editingCastId) overlay.querySelector('#sd_edit_name')?.focus?.();
      return;
    }

    const restoreOneBtn = target?.closest?.('[data-restore-one]');
    if (restoreOneBtn) {
      const nm = String(restoreOneBtn.dataset.restoreOne || '').trim().toLowerCase();
      rescanNote = '';
      mutateAndSync((st, ck, c) => {
        if (!ck) return;
        if (Array.isArray(st.livingWorld.dismissedByChat[ck])) {
          st.livingWorld.dismissedByChat[ck] = st.livingWorld.dismissedByChat[ck].filter((x) => x !== nm);
        }
        const t = getTracker(ck);
        if (st.livingWorld.autoDetectNpcs && Array.isArray(c.chat) && c.chat.length) {
          scanStChatForNpcs(st, ck, c, c.chat, t);
        }
      });
      return;
    }

    const delCastBtn = target?.closest?.('[data-del-cast]');
    if (delCastBtn) {
      e.stopPropagation();
      const id = delCastBtn.dataset.delCast;
      if (editingCastId === id) editingCastId = null;
      mutateAndSync((st, ck) => {
        if (!ck) return;
        const lw = st.livingWorld;
        if (Array.isArray(lw.castByChat[ck])) {
          lw.castByChat[ck] = lw.castByChat[ck].filter((m) => m.id !== id);
        }
        if (Array.isArray(lw.autoByChat[ck])) {
          const hit = lw.autoByChat[ck].find((m) => m.id === id);
          if (hit) {
            const dis = new Set(Array.isArray(lw.dismissedByChat[ck]) ? lw.dismissedByChat[ck] : []);
            dis.add(hit.name.toLowerCase());
            lw.dismissedByChat[ck] = Array.from(dis).slice(0, 60);
            lw.autoByChat[ck] = lw.autoByChat[ck].filter((m) => m.id !== id);
          }
        }
      });
      return;
    }

    const cycleCastBtn = target?.closest?.('[data-cycle-cast]');
    if (cycleCastBtn) {
      const id = cycleCastBtn.dataset.cycleCast;
      const order = ['active', 'offscreen', 'muted'];
      mutateAndSync((st, ck) => {
        if (!ck) return;
        const lw = st.livingWorld;
        let touched = false;
        if (Array.isArray(lw.castByChat[ck])) {
          lw.castByChat[ck] = lw.castByChat[ck].map((m) => {
            if (m.id !== id) return m;
            touched = true;
            return { ...m, status: order[(order.indexOf(m.status) + 1) % order.length] };
          });
        }
        if (!touched && Array.isArray(lw.autoByChat[ck])) {
          lw.autoByChat[ck] = lw.autoByChat[ck].map((m) => {
            if (m.id !== id) return m;
            return { ...m, status: order[(order.indexOf(m.status) + 1) % order.length], statusLocked: true };
          });
        }
      });
      return;
    }

    const delCustomBtn = target?.closest?.('[data-del-custom]');
    if (delCustomBtn) {
      e.stopPropagation();
      const id = delCustomBtn.dataset.delCustom;
      mutateAndSync((st) => {
        st.customDials = st.customDials.filter((d) => d.id !== id);
        st.activeDials = st.activeDials.filter((x) => x !== id);
      });
      return;
    }

    const dialBtn = target?.closest?.('[data-dial]');
    if (dialBtn) {
      const id = dialBtn.dataset.dial;
      mutateAndSync((st) => {
        const has = st.activeDials.includes(id);
        st.activeDials = has ? st.activeDials.filter((x) => x !== id) : [...st.activeDials, id];
      });
      return;
    }

    const modeBtn = target?.closest?.('[data-mode]');
    if (modeBtn) {
      mutateAndSync((st) => { st.sticky = modeBtn.dataset.mode === 'sticky'; });
      return;
    }

    const levelBtn = target?.closest?.('[data-level]');
    if (levelBtn) {
      mutateAndSync((st) => {
        const lv = levelBtn.dataset.level;
        st.antiSlop.level = lv === 'strict' || lv === 'custom' ? lv : 'light';
        st.antiSlop.enabled = true;
      });
      return;
    }

    const rmBanBtn = target?.closest?.('[data-rm-ban]');
    if (rmBanBtn) {
      const idx = Number(rmBanBtn.dataset.rmBan);
      mutateAndSync((st) => {
        if (Number.isInteger(idx) && idx >= 0 && idx < st.antiSlop.customBans.length) {
          st.antiSlop.customBans.splice(idx, 1);
        }
      });
      return;
    }

    const sugBtn = target?.closest?.('[data-add-suggest]');
    if (sugBtn) {
      const phrase = sugBtn.dataset.addSuggest?.trim();
      if (phrase) {
        mutateAndSync((st) => {
          if (!st.antiSlop.customBans.some((x) => x.toLowerCase() === phrase.toLowerCase())) {
            st.antiSlop.customBans.push(phrase);
          }
          st.antiSlop.enabled = true;
        });
      }
      return;
    }

    const actBtn = target?.closest?.('[data-act]');
    if (!actBtn) return;
    const act = actBtn.dataset.act;

    if (act === 'close') {
      closeSheet();
    } else if (act === 'footerJump') {
      const c = getStContext();
      const st = ensureStore(c);
      const targetSec = armedCount(st) > 0 ? 'dials' : 'pulse';
      openSections.add(targetSec);
      saveOpenSections();
      syncAll();
      (targetSec === 'dials' ? secDialsEl : secPulseEl)?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    } else if (act === 'footerAction') {
      const c = getStContext();
      const st = ensureStore(c);
      const ck = getCurrentChatKey(c);
      const t = getTracker(ck);
      if (armedCount(st) > 0 || t.forcePulse) {
        mutateAndSync((s, k) => {
          s.activeDials = [];
          s.whisper = '';
          const tr = getTracker(k);
          tr.forcePulse = false;
          tr.forcedKind = null;
        });
      } else {
        closeSheet();
      }
    } else if (act === 'toggleWorldEnabled') {
      mutateAndSync((st) => { st.livingWorld.worldEnabled = !st.livingWorld.worldEnabled; });
    } else if (act === 'toggleQuietGuard') {
      mutateAndSync((st) => { st.livingWorld.quietGuard = !st.livingWorld.quietGuard; });
    } else if (act === 'toggleAutoDetect') {
      mutateAndSync((st) => { st.livingWorld.autoDetectNpcs = !st.livingWorld.autoDetectNpcs; });
    } else if (act === 'toggleIncludeCast') {
      mutateAndSync((st) => { st.livingWorld.includeCast = !st.livingWorld.includeCast; });
    } else if (act === 'toggleNpcList') {
      showNpcList = !showNpcList;
      if (showNpcList) showCastForm = false;
      else editingCastId = null;
      saveUiPrefs();
      syncAll();
      if (showNpcList) npcPanelEl?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    } else if (act === 'cancelEditCast') {
      editingCastId = null;
      syncAll();
    } else if (act === 'rescanNpcs') {
      mutateAndSync((st, ck, c) => {
        if (!ck || !Array.isArray(c.chat) || !c.chat.length) {
          rescanNote = 'Open a chat with messages first so Auto-Read can scan it.';
          return;
        }
        const t = getTracker(ck);
        scanStChatForNpcs(st, ck, c, c.chat, t);
        const count = getCombinedCast(st.livingWorld, ck).filter((m) => m.source === 'auto').length;
        rescanNote = `Scanned ${t.lastScanMsgCount} msgs (${t.lastScanChars >= 1000 ? (t.lastScanChars / 1000).toFixed(1) + 'k' : t.lastScanChars} chars) · ${count} auto NPC${count === 1 ? '' : 's'} shown.`;
      });
    } else if (act === 'resetDismissed') {
      rescanNote = '';
      mutateAndSync((st, ck, c) => {
        if (!ck) return;
        delete st.livingWorld.dismissedByChat[ck];
        if (st.livingWorld.autoDetectNpcs && Array.isArray(c.chat) && c.chat.length) {
          scanStChatForNpcs(st, ck, c, c.chat, getTracker(ck));
        }
      });
    } else if (act === 'forcePulse') {
      mutateAndSync((_st, ck) => {
        const t = getTracker(ck);
        if (t.forcePulse && t.forcedKind === null) {
          t.forcePulse = false;
          t.forcedKind = null;
        } else {
          t.forcePulse = true;
          t.forcedKind = null;
        }
      });
    } else if (act === 'toggleCastForm') {
      showCastForm = !showCastForm;
      if (showCastForm) {
        showNpcList = false;
        saveUiPrefs();
        editingCastId = null;
      }
      syncAll();
      if (showCastForm) castNameEl.focus();
    } else if (act === 'saveCast') {
      submitCast();
    } else if (act === 'toggleNewForm') {
      showNewForm = !showNewForm;
      syncAll();
      if (showNewForm) newLabelEl.focus();
    } else if (act === 'saveCustomDial') {
      const icon = newIconEl.value.trim() || '✨';
      const label = newLabelEl.value.trim().slice(0, 32);
      const instruction = newInstEl.value.trim().slice(0, 320);
      if (!label || !instruction) return;
      mutateAndSync((st) => {
        st.customDials = [
          ...st.customDials,
          { id: `cd_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, icon, label, instruction },
        ].slice(0, 24);
        newIconEl.value = '✨';
        newLabelEl.value = '';
        newInstEl.value = '';
        showNewForm = false;
      });
    } else if (act === 'clear') {
      mutateAndSync((st, ck) => {
        st.activeDials = [];
        st.whisper = '';
        const t = getTracker(ck);
        t.forcePulse = false;
        t.forcedKind = null;
      });
    } else if (act === 'toggleSlop') {
      mutateAndSync((st) => { st.antiSlop.enabled = !st.antiSlop.enabled; });
    } else if (act === 'addBan') {
      addCustomBan();
    } else if (act === 'togglePreview') {
      showPreview = !showPreview;
      saveUiPrefs();
      syncAll();
    }
  });

  // Prevent ST keyboard shortcuts from firing while typing inside Silent Director inputs
  overlay.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      e.stopPropagation();
      closeSheet();
      return;
    }
    if (e.key === 'Enter' && editingCastId) {
      const el = e.target;
      if (el && (el.id === 'sd_edit_name' || el.id === 'sd_edit_tie')) {
        e.preventDefault();
        e.stopPropagation();
        submitEditCast(editingCastId);
        return;
      }
    }
    if (e.target && e.target.closest && e.target.closest('input, select, textarea')) {
      e.stopPropagation();
    }
  });

  banInputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addCustomBan(); }
  });
  castTieEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); submitCast(); }
  });

  whisperEl.addEventListener('input', () => {
    const c = getStContext();
    if (!c) return;
    const st = ensureStore(c);
    st.whisper = whisperEl.value.slice(0, 280);
    saveStore(c, getCurrentChatKey(c));
    syncRestingPrompt(c);
    syncAll();
  });

  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen) closeSheet(); });
  window.addEventListener('resize', () => { if (isOpen) placeDropdown(); });
  window.visualViewport?.addEventListener('resize', () => { if (isOpen) placeDropdown(); });

  // Subscribe to SillyTavern lifecycle events
  const { eventSource, eventTypes } = ctx;
  if (eventSource && eventTypes) {
    if (eventTypes.CHAT_CHANGED) {
      eventSource.on(eventTypes.CHAT_CHANGED, () => {
        editingCastId = null;
        rescanNote = '';
        pendingTurn = null;
        warnMsg = '';
        const c = getStContext();
        if (c) {
          const st = ensureStore(c);
          const ck = getCurrentChatKey(c);
          if (ck && Array.isArray(c.chat) && c.chat.length) {
            const t = getTracker(ck);
            t.lastSceneMode = detectSceneMode(normalizeStMessages(c.chat));
            t.heldByQuiet = st.livingWorld.quietGuard && t.lastSceneMode === 'quiet';
            if (st.livingWorld.autoDetectNpcs) {
              if (scanStChatForNpcs(st, ck, c, c.chat, t)) saveStore(c, ck);
            }
          }
          syncRestingPrompt(c);
        }
        placeTopBarBtn();
        syncAll();
      });
    }
    if (eventTypes.MESSAGE_RECEIVED) {
      eventSource.on(eventTypes.MESSAGE_RECEIVED, () => commitPendingTurn());
    }
    if (eventTypes.GENERATION_STOPPED) {
      eventSource.on(eventTypes.GENERATION_STOPPED, () => cancelPendingTurn());
    }
    if (eventTypes.GENERATION_ENDED) {
      eventSource.on(eventTypes.GENERATION_ENDED, () => {
        // Safety cleanup if a turn ended without firing MESSAGE_RECEIVED (e.g. error)
        if (pendingTurn) cancelPendingTurn();
      });
    }
  }

  placeTopBarBtn();
  syncRestingPrompt(ctx);
  syncAll();
}

// Boot safely once SillyTavern context & DOM are ready
(function boot() {
  let tries = 0;
  const attempt = () => {
    if (globalThis.SillyTavern?.getContext && document.getElementById('top-settings-holder')) {
      initUI();
      return;
    }
    if (++tries < 40) {
      setTimeout(attempt, 200);
    } else if (globalThis.SillyTavern?.getContext) {
      initUI();
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', attempt, { once: true });
  } else {
    attempt();
  }
})();
