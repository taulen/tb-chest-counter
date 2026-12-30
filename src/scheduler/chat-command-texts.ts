/**
 * The words of the chat command replies (scheduler/chat-commands.ts), per
 * language: en / es / fr / ru / de, the site's languages. The words for the
 * board's figures are the site's own (Might, Guards, Gold Pass, On pace,
 * Behind pace … in lib/i18n/*.js), so a reply and the page say the same.
 * The command words themselves stay English in every language (they always
 * work); localized ones are accepted too (chat-commands.ts ALIASES).
 *
 * Replies are plain text: no link (the game blocks them), glyph AND words for
 * every state (✓ reached, ◐ on pace, ↓ behind).
 *
 * These are each reply's first wording. Other wordings of the same lines are
 * in chat-command-variants.ts: every reply that goes out is one of several
 * versions, the one least like the scanner account's recent messages
 * (chat-variety.ts).
 */
import type { UserLanguage } from '../data/repositories/user-repo.js';
import type { BreakdownSectionKey } from '../data/member-source-breakdown.js';

export type ReplyLanguage = UserLanguage;

/** Plural forms, picked by Intl.PluralRules (Russian has few/many). */
export interface Forms { one: string; few?: string; many?: string; other: string }

export interface CommandTexts {
  locale: string;
  points: Forms;
  chests: Forms;
  /** "this week (day 3 of 7)", lower case, mid-sentence. */
  thisWeek: (day: number, days: number) => string;
  rankOf: (rank: number, total: number) => string;
  today: (what: string) => string;
  goalReached: (goal: string) => string;
  goalOnPace: (goal: string, pace: string) => string;
  goalBehind: (goal: string, pace: string, toGo: string) => string;
  /** After a goal line or a progress week: the goal counts only from the member's join. */
  fromJoin: string;
  lastWeek: (what: string) => string;
  might: string;
  guards: string;
  goldPass: string;
  goldPassPrevious: string;
  topHead: (n: number, week: string) => string;
  pointsChests: string;
  you: string;
  progressHead: (name: string, weeks: number) => string;
  goalWord: string;
  notInClanYet: string;
  thisWeekSoFar: string;
  eventsHead: string;
  /** A running event; `left` null when its end isn't known. */
  liveNow: (name: string, left: string | null) => string;
  nextUp: (name: string, until: string) => string;
  noEvents: string;
  calendarDown: string;
  units: { d: string; h: string; m: string; space: boolean };
  missingHead: (week: string, n: number, total: number) => string;
  missingPace: (pace: string, goal: string) => string;
  nobodyBehind: (week: string) => string;
  noGoal: string;
  andMore: (n: number) => string;
  /** A leaders-only command asked by someone else. */
  leadersOnly: (command: string) => string;
  notOnBoard: string;
  /** "Chests counted 12m ago · next count in 18m": the numbers are the last scan's. */
  counted: (ago: string, next: string | null) => string;
  countedJustNow: (next: string | null) => string;
  /** The board's source sections (the FAQ's points table); the vault is the game's own name. */
  sections: Record<Exclude<BreakdownSectionKey, 'vault'>, string>;
  /** A scored event running now, its standings read `ago` ago. */
  scoreLive: (name: string, ago: string) => string;
  scoreEnded: (name: string, date: string) => string;
  /** How far behind the next place up. */
  scoreGap: (gap: string, rank: number) => string;
  scoreNone: string;
  noScoredEvent: string;
  siteIs: (site: string) => string;
  siteUnknown: string;
  siteCode: string;
  siteCodePrivate: string;
  inactiveHead: (days: number, n: number, total: number) => string;
  inactiveNone: (days: number) => string;
  helpHead: string;
  /** How to sign in: "code" for a code, and the site (spaced out, never a link; null when unknown). */
  helpCode: (site: string | null) => string;
  /** The same in the group chat: the code never goes there. */
  helpCodePrivate: (site: string | null) => string;
  helpLeaders: (commands: string) => string;
  /** A command the clan switched off (Clans → Chat commands); `help` lists the rest. */
  commandOff: (command: string) => string;
  /** Between the command words in `help`'s list (the same in every language). */
  listSep: string;
  /** One line of `top`: place, name, points, chests (the same in every language). */
  topLine: (rank: number, name: string, points: string, chests: string) => string;
  /** `chats`: the heading over the clan's own list of chats to join. */
  chatsHead: string;
  /** One chat of that list, as the admins wrote it (the same in every language). */
  chatsLine: (chat: string) => string;
  /** `wealth`: the clan's wealth (a short figure: 299.9M). */
  wealthHead: (wealth: string) => string;
  /** Held at its milestone. */
  wealthHeld: (milestone: string) => string;
  /** Climbing to the next milestone; `eta` ("15d") when known. */
  wealthClimbing: (next: string, eta: string | null) => string;
  /** Sliding back to its milestone; `eta` when known. */
  wealthSliding: (milestone: string, eta: string | null) => string;
  /** The chests' pace a day against what pushing past the milestone takes, and the share. */
  wealthPace: (gain: string, need: string, share: string, milestone: string) => string;
  /** What pushing past the milestone needs more a day: wealth, and chests at this week's mix. */
  wealthGap: (gap: string, chests: string, milestone: string) => string;
  /** The chest points per member a week it takes in all; `now` their average over the last `days` days, `goal` the weekly goal when set. */
  wealthPoints: (need: string, now: string, goal: string | null, days: number) => string;
  /** The gap in chests of one source alone: "+943 Level 25 Crypt · +450 …". */
  wealthKinds: (list: string) => string;
  /** The chests already beat the decay above the milestone. */
  wealthDone: (milestone: string) => string;
  wealthNoPace: string;
  wealthNotRead: string;
}

export const RU_WEEKS: Forms = { one: 'неделя', few: 'недели', many: 'недель', other: 'недели' };
const LIST_SEP = ' · ';
const TOP_LINE = (rank: number, name: string, points: string, chests: string): string => `${rank}. ${name} ${points} (${chests})`;
const CHAT_LINE = (chat: string): string => `• ${chat}`;

export const COMMAND_TEXTS: Record<ReplyLanguage, CommandTexts> = {
  en: {
    locale: 'en-US',
    points: { one: 'point', other: 'points' },
    chests: { one: 'chest', other: 'chests' },
    thisWeek: (d, n) => `this week (day ${d} of ${n})`,
    rankOf: (r, t) => `#${r} of ${t}`,
    today: (w) => `Today: ${w}`,
    goalReached: (g) => `Weekly goal ${g}: reached ✓`,
    goalOnPace: (g, p) => `Weekly goal ${g}: on pace ◐ (${p} by now)`,
    goalBehind: (g, p, r) => `Weekly goal ${g}: behind pace ↓ (${p} by now) · ${r} to go`,
    fromJoin: '(since you joined)',
    lastWeek: (w) => `Last week: ${w}`,
    might: 'Might',
    guards: 'Guards',
    goldPass: 'Gold Pass',
    goldPassPrevious: 'Gold Pass (last cycle)',
    topHead: (n, week) => `Top ${n} ${week}`,
    pointsChests: 'points (chests)',
    you: 'You',
    progressHead: (name, n) => `${name} — last ${n} weeks (points · rank)`,
    goalWord: 'goal',
    notInClanYet: 'not in the clan yet',
    thisWeekSoFar: 'This week so far',
    eventsHead: 'Events',
    liveNow: (name, left) => (left ? `Now: ${name} — ends in ${left}` : `Now: ${name}`),
    nextUp: (name, until) => `Next: ${name} — in ${until}`,
    noEvents: 'No events in the calendar right now.',
    calendarDown: "The event calendar can't be read right now. Try again later.",
    units: { d: 'd', h: 'h', m: 'm', space: false },
    missingHead: (week, n, total) => `Behind pace ${week}: ${n} of ${total}`,
    missingPace: (p, g) => `Pace by now: ${p} of ${g}`,
    nobodyBehind: (week) => `Nobody is behind pace ${week} ✓`,
    noGoal: 'The clan has no weekly goal set, so nobody is behind.',
    andMore: (n) => `… and ${n} more`,
    leadersOnly: (cmd) => `Only clan leaders can use “${cmd}”.`,
    notOnBoard: "I can't find you on the clan's board yet. Try again after the next scan.",
    counted: (ago, next) => `Chests counted ${ago} ago${next ? ` · next count in ${next}` : ''}`,
    countedJustNow: (next) => `Chests counted just now${next ? ` · next count in ${next}` : ''}`,
    sections: { crypts: 'Crypts & Citadels', heroic: 'Heroic Monsters', squads: 'Epic Squads', runic: 'Runic Raids', events: 'Events', tournaments: 'Tournaments', shops: 'Shops', other: 'Other' },
    scoreLive: (name, ago) => `${name} — running, standings read ${ago} ago`,
    scoreEnded: (name, date) => `${name} — ended ${date}`,
    scoreGap: (gap, rank) => `${gap} behind #${rank}`,
    scoreNone: 'You have no score in it yet.',
    noScoredEvent: 'No scored event is running right now.',
    siteIs: (site) => `TB Chest Counter, the clan tracker by taulen, is a website: open ${site} in your browser.`,
    siteUnknown: 'TB Chest Counter, the clan tracker by taulen, is a website. Ask your clan leaders for its address.',
    siteCode: 'No account yet? Reply "code" for your sign-in code.',
    siteCodePrivate: 'No account yet? Write "code" and your sign-in code comes to you privately.',
    inactiveHead: (days, n, total) => `No chest in ${days}+ days: ${n} of ${total}`,
    inactiveNone: (days) => `Everyone has collected a chest in the last ${days} days ✓`,
    helpHead: 'TB Chest Counter (the clan tracker by taulen). Message me one word:',
    helpCode: (site) => `code: your sign-in code for ${site ?? 'the site'}`,
    helpCodePrivate: (site) => `code: your sign-in code for ${site ?? 'the site'}, sent to you privately`,
    helpLeaders: (cmds) => `Leaders: ${cmds}`,
    commandOff: (cmd) => `Your clan has switched “${cmd}” off. Write “help” for the commands it uses.`,
    listSep: LIST_SEP,
    topLine: TOP_LINE,
    chatsHead: 'Chats to join:',
    chatsLine: CHAT_LINE,
    wealthHead: (w) => `Clan wealth ${w}`,
    wealthHeld: (m) => `held at ${m}`,
    wealthClimbing: (n, e) => (e ? `climbing to ${n}, about ${e} away` : `climbing to ${n}`),
    wealthSliding: (m, e) => (e ? `sliding back to ${m}, there in about ${e}` : `sliding back to ${m}`),
    wealthPace: (g, n, s, m) => `Chests add ${g} a day; pushing past ${m} takes ${n} (${s})`,
    wealthGap: (gap, c, m) => `To push past ${m}: ${gap} more a day, about ${c} more chests a day`,
    wealthPoints: (n, now, goal, d) => `Points needed: ${n} per member a week (last ${d} days: ${now}${goal ? `, weekly goal ${goal}` : ''})`,
    wealthKinds: (l) => `Or one source alone, a day: ${l}`,
    wealthDone: (m) => `The chests already beat the decay above ${m} ✓`,
    wealthNoPace: 'No pace yet: no chest value is measured.',
    wealthNotRead: "The clan's wealth hasn't been read yet. Try again after the next scan.",
  },
  es: {
    locale: 'es-ES',
    points: { one: 'punto', other: 'puntos' },
    chests: { one: 'cofre', other: 'cofres' },
    thisWeek: (d, n) => `esta semana (día ${d} de ${n})`,
    rankOf: (r, t) => `#${r} de ${t}`,
    today: (w) => `Hoy: ${w}`,
    goalReached: (g) => `Objetivo semanal ${g}: alcanzado ✓`,
    goalOnPace: (g, p) => `Objetivo semanal ${g}: a buen ritmo ◐ (${p} a estas alturas)`,
    goalBehind: (g, p, r) => `Objetivo semanal ${g}: por detrás del ritmo ↓ (${p} a estas alturas) · faltan ${r}`,
    fromJoin: '(desde que te uniste)',
    lastWeek: (w) => `Semana pasada: ${w}`,
    might: 'Poder',
    guards: 'Guardias',
    goldPass: 'Pase de oro',
    goldPassPrevious: 'Pase de oro (ciclo anterior)',
    topHead: (n, week) => `Top ${n} ${week}`,
    pointsChests: 'puntos (cofres)',
    you: 'Tú',
    progressHead: (name, n) => `${name} — últimas ${n} semanas (puntos · puesto)`,
    goalWord: 'objetivo',
    notInClanYet: 'aún no estabas en el clan',
    thisWeekSoFar: 'Esta semana hasta ahora',
    eventsHead: 'Eventos',
    liveNow: (name, left) => (left ? `Ahora: ${name} — termina en ${left}` : `Ahora: ${name}`),
    nextUp: (name, until) => `Próximo: ${name} — en ${until}`,
    noEvents: 'No hay eventos en el calendario ahora mismo.',
    calendarDown: 'No se puede leer el calendario de eventos ahora mismo. Prueba más tarde.',
    units: { d: 'd', h: 'h', m: 'min', space: true },
    missingHead: (week, n, total) => `Por detrás del ritmo ${week}: ${n} de ${total}`,
    missingPace: (p, g) => `Ritmo a estas alturas: ${p} de ${g}`,
    nobodyBehind: (week) => `Nadie va por detrás del ritmo ${week} ✓`,
    noGoal: 'El clan no tiene objetivo semanal, así que nadie va por detrás.',
    andMore: (n) => `… y ${n} más`,
    leadersOnly: (cmd) => `Solo los líderes del clan pueden usar «${cmd}».`,
    notOnBoard: 'Todavía no te encuentro en la clasificación del clan. Prueba de nuevo tras el próximo escaneo.',
    counted: (ago, next) => `Cofres contados hace ${ago}${next ? ` · próximo recuento en ${next}` : ''}`,
    countedJustNow: (next) => `Cofres contados ahora mismo${next ? ` · próximo recuento en ${next}` : ''}`,
    sections: { crypts: 'Criptas y ciudadelas', heroic: 'Monstruos heroicos', squads: 'Escuadras épicas', runic: 'Incursiones rúnicas', events: 'Eventos', tournaments: 'Torneos', shops: 'Tiendas', other: 'Otros' },
    scoreLive: (name, ago) => `${name} — en curso, clasificación leída hace ${ago}`,
    scoreEnded: (name, date) => `${name} — terminó el ${date}`,
    scoreGap: (gap, rank) => `a ${gap} del #${rank}`,
    scoreNone: 'Aún no tienes puntuación en este evento.',
    noScoredEvent: 'Ahora mismo no hay ningún evento con puntuación en curso.',
    siteIs: (site) => `TB Chest Counter, el tracker del clan de taulen, es una web: abre ${site} en tu navegador.`,
    siteUnknown: 'TB Chest Counter, el tracker del clan de taulen, es una web. Pide la dirección a los líderes del clan.',
    siteCode: '¿Aún sin cuenta? Responde «code» y te envío tu código de acceso.',
    siteCodePrivate: '¿Aún sin cuenta? Escribe «code» y te llega tu código de acceso en privado.',
    inactiveHead: (days, n, total) => `Sin cofres en ${days}+ días: ${n} de ${total}`,
    inactiveNone: (days) => `Todos han conseguido un cofre en los últimos ${days} días ✓`,
    helpHead: 'TB Chest Counter (el tracker del clan de taulen). Escríbeme una palabra:',
    helpCode: (site) => `code: tu código de acceso para ${site ?? 'la web'}`,
    helpCodePrivate: (site) => `code: tu código de acceso para ${site ?? 'la web'}, te llega en privado`,
    helpLeaders: (cmds) => `Líderes: ${cmds}`,
    commandOff: (cmd) => `Tu clan ha desactivado «${cmd}». Escribe «help» para ver los comandos que usa.`,
    listSep: LIST_SEP,
    topLine: TOP_LINE,
    chatsHead: 'Chats a los que unirte:',
    chatsLine: CHAT_LINE,
    wealthHead: (w) => `Riqueza del clan ${w}`,
    wealthHeld: (m) => `estancada en ${m}`,
    wealthClimbing: (n, e) => (e ? `subiendo hacia ${n}, a unos ${e}` : `subiendo hacia ${n}`),
    wealthSliding: (m, e) => (e ? `bajando de vuelta a ${m}, llega en unos ${e}` : `bajando de vuelta a ${m}`),
    wealthPace: (g, n, s, m) => `Los cofres suman ${g} al día; superar ${m} requiere ${n} (${s})`,
    wealthGap: (gap, c, m) => `Para superar ${m}: ${gap} más al día, unos ${c} cofres más al día`,
    wealthPoints: (n, now, goal, d) => `Puntos necesarios: ${n} por miembro a la semana (últimos ${d} días: ${now}${goal ? `, objetivo semanal ${goal}` : ''})`,
    wealthKinds: (l) => `O una sola fuente, al día: ${l}`,
    wealthDone: (m) => `Los cofres ya superan la pérdida por encima de ${m} ✓`,
    wealthNoPace: 'Aún no hay ritmo: no hay ningún valor de cofre medido.',
    wealthNotRead: 'La riqueza del clan aún no se ha leído. Prueba después del próximo escaneo.',
  },
  fr: {
    locale: 'fr-FR',
    points: { one: 'point', other: 'points' },
    chests: { one: 'coffre', other: 'coffres' },
    thisWeek: (d, n) => `cette semaine (jour ${d} sur ${n})`,
    rankOf: (r, t) => `#${r} sur ${t}`,
    today: (w) => `Aujourd’hui : ${w}`,
    goalReached: (g) => `Objectif hebdo ${g} : atteint ✓`,
    goalOnPace: (g, p) => `Objectif hebdo ${g} : dans le rythme ◐ (${p} à ce stade)`,
    goalBehind: (g, p, r) => `Objectif hebdo ${g} : en retard sur le rythme ↓ (${p} à ce stade) · encore ${r}`,
    fromJoin: '(depuis votre arrivée)',
    lastWeek: (w) => `Semaine dernière : ${w}`,
    might: 'Puissance',
    guards: 'Gardes',
    goldPass: 'Passe Doré',
    goldPassPrevious: 'Passe Doré (cycle précédent)',
    topHead: (n, week) => `Top ${n} ${week}`,
    pointsChests: 'points (coffres)',
    you: 'Vous',
    progressHead: (name, n) => `${name} — ${n} dernières semaines (points · rang)`,
    goalWord: 'objectif',
    notInClanYet: 'pas encore dans le clan',
    thisWeekSoFar: 'Cette semaine jusqu’ici',
    eventsHead: 'Événements',
    liveNow: (name, left) => (left ? `En cours : ${name} — se termine dans ${left}` : `En cours : ${name}`),
    nextUp: (name, until) => `À venir : ${name} — dans ${until}`,
    noEvents: 'Aucun événement au calendrier pour le moment.',
    calendarDown: 'Le calendrier des événements est illisible pour le moment. Réessayez plus tard.',
    units: { d: 'j', h: 'h', m: 'min', space: true },
    missingHead: (week, n, total) => `En retard sur le rythme ${week} : ${n} sur ${total}`,
    missingPace: (p, g) => `Rythme à ce stade : ${p} sur ${g}`,
    nobodyBehind: (week) => `Personne n’est en retard sur le rythme ${week} ✓`,
    noGoal: 'Le clan n’a pas d’objectif hebdo : personne n’est en retard.',
    andMore: (n) => `… et ${n} de plus`,
    leadersOnly: (cmd) => `Seuls les chefs du clan peuvent utiliser « ${cmd} ».`,
    notOnBoard: 'Je ne vous trouve pas encore au classement du clan. Réessayez après le prochain scan.',
    counted: (ago, next) => `Coffres comptés il y a ${ago}${next ? ` · prochain comptage dans ${next}` : ''}`,
    countedJustNow: (next) => `Coffres comptés à l’instant${next ? ` · prochain comptage dans ${next}` : ''}`,
    sections: { crypts: 'Cryptes & Citadelles', heroic: 'Monstres héroïques', squads: 'Escouades épiques', runic: 'Raids runiques', events: 'Événements', tournaments: 'Tournois', shops: 'Boutiques', other: 'Autre' },
    scoreLive: (name, ago) => `${name} — en cours, classement lu il y a ${ago}`,
    scoreEnded: (name, date) => `${name} — terminé le ${date}`,
    scoreGap: (gap, rank) => `à ${gap} du #${rank}`,
    scoreNone: 'Vous n’avez pas encore de score dans cet événement.',
    noScoredEvent: 'Aucun événement à score en cours pour le moment.',
    siteIs: (site) => `TB Chest Counter, le tracker de clan de taulen, est un site web : ouvrez ${site} dans votre navigateur.`,
    siteUnknown: 'TB Chest Counter, le tracker de clan de taulen, est un site web. Demandez son adresse aux chefs du clan.',
    siteCode: 'Pas encore de compte ? Répondez « code » pour recevoir votre code de connexion.',
    siteCodePrivate: 'Pas encore de compte ? Écrivez « code » et votre code de connexion vous arrive en privé.',
    inactiveHead: (days, n, total) => `Aucun coffre depuis ${days}+ jours : ${n} sur ${total}`,
    inactiveNone: (days) => `Tout le monde a récupéré un coffre ces ${days} derniers jours ✓`,
    helpHead: 'TB Chest Counter (le tracker de clan de taulen). Écrivez-moi un mot :',
    helpCode: (site) => `code : votre code de connexion pour ${site ?? 'le site'}`,
    helpCodePrivate: (site) => `code : votre code de connexion pour ${site ?? 'le site'}, envoyé en privé`,
    helpLeaders: (cmds) => `Chefs : ${cmds}`,
    commandOff: (cmd) => `Votre clan a désactivé « ${cmd} ». Écrivez « help » pour les commandes qu’il utilise.`,
    listSep: LIST_SEP,
    topLine: TOP_LINE,
    chatsHead: 'Chats à rejoindre :',
    chatsLine: CHAT_LINE,
    wealthHead: (w) => `Richesse du clan ${w}`,
    wealthHeld: (m) => `bloquée à ${m}`,
    wealthClimbing: (n, e) => (e ? `en route vers ${n}, encore environ ${e}` : `en route vers ${n}`),
    wealthSliding: (m, e) => (e ? `redescend vers ${m}, dans environ ${e}` : `redescend vers ${m}`),
    wealthPace: (g, n, s, m) => `Les coffres ajoutent ${g} par jour ; dépasser ${m} demande ${n} (${s})`,
    wealthGap: (gap, c, m) => `Pour dépasser ${m} : ${gap} de plus par jour, environ ${c} coffres de plus par jour`,
    wealthPoints: (n, now, goal, d) => `Points nécessaires : ${n} par membre et par semaine (${d} derniers jours : ${now}${goal ? `, objectif hebdomadaire ${goal}` : ''})`,
    wealthKinds: (l) => `Ou une seule source, par jour : ${l}`,
    wealthDone: (m) => `Les coffres dépassent déjà la perte au-dessus de ${m} ✓`,
    wealthNoPace: 'Pas encore de rythme : aucune valeur de coffre mesurée.',
    wealthNotRead: "La richesse du clan n'a pas encore été lue. Réessayez après le prochain scan.",
  },
  ru: {
    locale: 'ru-RU',
    points: { one: 'очко', few: 'очка', many: 'очков', other: 'очка' },
    chests: { one: 'сундук', few: 'сундука', many: 'сундуков', other: 'сундука' },
    thisWeek: (d, n) => `на этой неделе (день ${d} из ${n})`,
    rankOf: (r, t) => `#${r} из ${t}`,
    today: (w) => `Сегодня: ${w}`,
    goalReached: (g) => `Недельная цель ${g}: достигнута ✓`,
    goalOnPace: (g, p) => `Недельная цель ${g}: в темпе ◐ (${p} к этому моменту)`,
    goalBehind: (g, p, r) => `Недельная цель ${g}: отставание от темпа ↓ (${p} к этому моменту) · осталось ${r}`,
    fromJoin: '(с вашего вступления)',
    lastWeek: (w) => `Прошлая неделя: ${w}`,
    might: 'Могущество',
    guards: 'Гвардия',
    goldPass: 'Золотой пропуск',
    goldPassPrevious: 'Золотой пропуск (прошлый цикл)',
    topHead: (n, week) => `Топ-${n} ${week}`,
    pointsChests: 'очки (сундуки)',
    you: 'Вы',
    progressHead: (name, n) => `${name} — последние ${n} ${pluralWord('ru-RU', n, RU_WEEKS)} (очки · место)`,
    goalWord: 'цель',
    notInClanYet: 'ещё не в клане',
    thisWeekSoFar: 'Эта неделя пока',
    eventsHead: 'События',
    liveNow: (name, left) => (left ? `Сейчас: ${name} — до конца ${left}` : `Сейчас: ${name}`),
    nextUp: (name, until) => `Далее: ${name} — через ${until}`,
    noEvents: 'Сейчас в календаре нет событий.',
    calendarDown: 'Календарь событий сейчас недоступен. Попробуйте позже.',
    units: { d: 'д', h: 'ч', m: 'мин', space: true },
    missingHead: (week, n, total) => `Отстают от темпа ${week}: ${n} из ${total}`,
    missingPace: (p, g) => `Темп к этому моменту: ${p} из ${g}`,
    nobodyBehind: (week) => `Никто не отстаёт от темпа ${week} ✓`,
    noGoal: 'У клана не задана недельная цель, поэтому отстающих нет.',
    andMore: (n) => `… и ещё ${n}`,
    leadersOnly: (cmd) => `Команда «${cmd}» только для руководства клана.`,
    notOnBoard: 'Пока не нахожу вас в рейтинге клана. Попробуйте после следующего сканирования.',
    counted: (ago, next) => `Сундуки посчитаны ${ago} назад${next ? ` · следующий подсчёт через ${next}` : ''}`,
    countedJustNow: (next) => `Сундуки только что посчитаны${next ? ` · следующий подсчёт через ${next}` : ''}`,
    sections: { crypts: 'Склепы и цитадели', heroic: 'Героические монстры', squads: 'Эпические отряды', runic: 'Рунические рейды', events: 'События', tournaments: 'Турниры', shops: 'Магазины', other: 'Прочее' },
    scoreLive: (name, ago) => `${name} — идёт, рейтинг прочитан ${ago} назад`,
    scoreEnded: (name, date) => `${name} — завершилось ${date}`,
    scoreGap: (gap, rank) => `${gap} до #${rank}`,
    scoreNone: 'У вас пока нет очков в этом событии.',
    noScoredEvent: 'Сейчас не идёт ни одного события с очками.',
    siteIs: (site) => `TB Chest Counter, трекер клана от taulen, — это сайт: откройте ${site} в браузере.`,
    siteUnknown: 'TB Chest Counter, трекер клана от taulen, — это сайт. Спросите адрес у руководства клана.',
    siteCode: 'Ещё нет аккаунта? Ответьте «code», и я пришлю код для входа.',
    siteCodePrivate: 'Ещё нет аккаунта? Напишите «code», и код для входа придёт вам в личные сообщения.',
    inactiveHead: (days, n, total) => `Без сундуков ${days}+ дн.: ${n} из ${total}`,
    inactiveNone: (days) => `Все собрали сундук за последние ${days} дн. ✓`,
    helpHead: 'TB Chest Counter (трекер клана от taulen). Напишите мне одно слово:',
    helpCode: (site) => `code: ваш код для входа на ${site ?? 'сайт'}`,
    helpCodePrivate: (site) => `code: ваш код для входа на ${site ?? 'сайт'}, придёт в личные сообщения`,
    helpLeaders: (cmds) => `Руководство: ${cmds}`,
    commandOff: (cmd) => `Ваш клан отключил «${cmd}». Напишите «help», чтобы увидеть доступные команды.`,
    listSep: LIST_SEP,
    topLine: TOP_LINE,
    chatsHead: 'Чаты, в которые стоит вступить:',
    chatsLine: CHAT_LINE,
    wealthHead: (w) => `Богатство клана ${w}`,
    wealthHeld: (m) => `застряло на ${m}`,
    wealthClimbing: (n, e) => (e ? `растёт к ${n}, ещё примерно ${e}` : `растёт к ${n}`),
    wealthSliding: (m, e) => (e ? `откатывается к ${m}, примерно через ${e}` : `откатывается к ${m}`),
    wealthPace: (g, n, s, m) => `Сундуки дают ${g} в день; чтобы пробить ${m}, нужно ${n} (${s})`,
    wealthGap: (gap, c, m) => `Чтобы пробить ${m}: на ${gap} больше в день, примерно на ${c} сундуков больше в день`,
    wealthPoints: (n, now, goal, d) => `Нужно очков: ${n} на участника в неделю (за последние ${d} дн.: ${now}${goal ? `, недельная цель ${goal}` : ''})`,
    wealthKinds: (l) => `Или только один источник, в день: ${l}`,
    wealthDone: (m) => `Сундуки уже перекрывают потерю выше ${m} ✓`,
    wealthNoPace: 'Темпа пока нет: ни один сундук ещё не измерен.',
    wealthNotRead: 'Богатство клана ещё не прочитано. Попробуйте после следующего сканирования.',
  },
  de: {
    locale: 'de-DE',
    points: { one: 'Punkt', other: 'Punkte' },
    chests: { one: 'Truhe', other: 'Truhen' },
    thisWeek: (d, n) => `diese Woche (Tag ${d} von ${n})`,
    rankOf: (r, t) => `#${r} von ${t}`,
    today: (w) => `Heute: ${w}`,
    goalReached: (g) => `Wochenziel ${g}: erreicht ✓`,
    goalOnPace: (g, p) => `Wochenziel ${g}: im Plan ◐ (${p} bis jetzt)`,
    goalBehind: (g, p, r) => `Wochenziel ${g}: hinter dem Plan ↓ (${p} bis jetzt) · noch ${r}`,
    fromJoin: '(seit deinem Beitritt)',
    lastWeek: (w) => `Letzte Woche: ${w}`,
    might: 'Macht',
    guards: 'Gardisten',
    goldPass: 'Goldener Pass',
    goldPassPrevious: 'Goldener Pass (letzter Zyklus)',
    topHead: (n, week) => `Top ${n} ${week}`,
    pointsChests: 'Punkte (Truhen)',
    you: 'Du',
    progressHead: (name, n) => `${name} — letzte ${n} Wochen (Punkte · Platz)`,
    goalWord: 'Ziel',
    notInClanYet: 'noch nicht im Clan',
    thisWeekSoFar: 'Diese Woche bisher',
    eventsHead: 'Events',
    liveNow: (name, left) => (left ? `Jetzt: ${name} — endet in ${left}` : `Jetzt: ${name}`),
    nextUp: (name, until) => `Als Nächstes: ${name} — in ${until}`,
    noEvents: 'Gerade keine Events im Kalender.',
    calendarDown: 'Der Eventkalender ist gerade nicht lesbar. Versuch es später noch einmal.',
    units: { d: 'T', h: 'Std.', m: 'Min.', space: true },
    missingHead: (week, n, total) => `Hinter dem Plan ${week}: ${n} von ${total}`,
    missingPace: (p, g) => `Soll bis jetzt: ${p} von ${g}`,
    nobodyBehind: (week) => `Niemand ist ${week} hinter dem Plan ✓`,
    noGoal: 'Der Clan hat kein Wochenziel, also ist niemand hinten dran.',
    andMore: (n) => `… und ${n} weitere`,
    leadersOnly: (cmd) => `Nur die Clanführung kann „${cmd}“ benutzen.`,
    notOnBoard: 'Ich finde dich noch nicht in der Clan-Rangliste. Versuch es nach dem nächsten Scan noch einmal.',
    counted: (ago, next) => `Truhen gezählt vor ${ago}${next ? ` · nächste Zählung in ${next}` : ''}`,
    countedJustNow: (next) => `Truhen gerade gezählt${next ? ` · nächste Zählung in ${next}` : ''}`,
    sections: { crypts: 'Grüfte & Festungen', heroic: 'Heldenhafte Monster', squads: 'Epische Trupps', runic: 'Runen-Raids', events: 'Events', tournaments: 'Turniere', shops: 'Läden', other: 'Sonstiges' },
    scoreLive: (name, ago) => `${name} — läuft, Rangliste gelesen vor ${ago}`,
    scoreEnded: (name, date) => `${name} — beendet am ${date}`,
    scoreGap: (gap, rank) => `${gap} hinter #${rank}`,
    scoreNone: 'Du hast in diesem Event noch keine Punkte.',
    noScoredEvent: 'Gerade läuft kein Event mit Punktestand.',
    siteIs: (site) => `TB Chest Counter, der Clan-Tracker von taulen, ist eine Website: öffne ${site} im Browser.`,
    siteUnknown: 'TB Chest Counter, der Clan-Tracker von taulen, ist eine Website. Frag die Clanführung nach der Adresse.',
    siteCode: 'Noch kein Konto? Antworte „code“ für deinen Anmeldecode.',
    siteCodePrivate: 'Noch kein Konto? Schreib „code“, dein Anmeldecode kommt privat.',
    inactiveHead: (days, n, total) => `Keine Truhe seit ${days}+ Tagen: ${n} von ${total}`,
    inactiveNone: (days) => `Alle haben in den letzten ${days} Tagen eine Truhe gesammelt ✓`,
    helpHead: 'TB Chest Counter (der Clan-Tracker von taulen). Schreib mir ein Wort:',
    helpCode: (site) => `code: dein Anmeldecode für ${site ?? 'die Website'}`,
    helpCodePrivate: (site) => `code: dein Anmeldecode für ${site ?? 'die Website'}, kommt privat`,
    helpLeaders: (cmds) => `Clanführung: ${cmds}`,
    commandOff: (cmd) => `Dein Clan hat „${cmd}“ ausgeschaltet. Schreib „help“ für die Befehle, die er nutzt.`,
    listSep: LIST_SEP,
    topLine: TOP_LINE,
    chatsHead: 'Chats zum Beitreten:',
    chatsLine: CHAT_LINE,
    wealthHead: (w) => `Clan-Wohlstand ${w}`,
    wealthHeld: (m) => `hängt bei ${m} fest`,
    wealthClimbing: (n, e) => (e ? `steigt Richtung ${n}, noch etwa ${e}` : `steigt Richtung ${n}`),
    wealthSliding: (m, e) => (e ? `fällt zurück auf ${m}, in etwa ${e}` : `fällt zurück auf ${m}`),
    wealthPace: (g, n, s, m) => `Truhen bringen ${g} pro Tag; um ${m} zu durchbrechen, braucht es ${n} (${s})`,
    wealthGap: (gap, c, m) => `Um ${m} zu durchbrechen: ${gap} mehr pro Tag, etwa ${c} Truhen mehr pro Tag`,
    wealthPoints: (n, now, goal, d) => `Nötige Punkte: ${n} pro Mitglied und Woche (letzte ${d} Tage: ${now}${goal ? `, Wochenziel ${goal}` : ''})`,
    wealthKinds: (l) => `Oder nur eine Quelle, pro Tag: ${l}`,
    wealthDone: (m) => `Die Truhen schlagen den Verfall über ${m} schon ✓`,
    wealthNoPace: 'Noch kein Tempo: kein Truhenwert gemessen.',
    wealthNotRead: 'Der Wohlstand des Clans wurde noch nicht gelesen. Versuche es nach dem nächsten Scan.',
  },
};

/** The plural form of `forms` for `n` in `locale`. */
export function pluralWord(locale: string, n: number, forms: Forms): string {
  const cat = new Intl.PluralRules(locale).select(n) as keyof Forms;
  return forms[cat] ?? forms.other;
}
