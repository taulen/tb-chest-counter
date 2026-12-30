"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.COMMAND_TEXT_VARIANTS = void 0;
exports.wordingsOf = wordingsOf;
exports.commandTexts = commandTexts;
/**
 * Other wordings of the chat command replies (docs/chat-commands.md#every-reply-worded-differently).
 *
 * The scanner account answers many members with the same kinds of message,
 * and repeated text is a spam signal: the game muted the account twice in Nov
 * 2026, and tbclanportal (Dec 2026) found the same — "repeated text is what
 * gets a chat muted". So each line of a reply has a few wordings: its first
 * one in chat-command-texts.ts, the others here. Every reply is drawn in
 * several versions and the one least like the account's recent messages goes
 * out (chat-variety.ts, chat-commands.ts answerChatCommands).
 *
 * Every wording of a line says the same things as the first: the same numbers,
 * names and words passed in, the same glyph (✓ reached, ◐ on pace, ↓ behind),
 * and on the site and help lines the tracker's name and its maker's
 * (tests/scheduler/chat-command-variants.test.ts holds them to it). The game's
 * and the site's own words (Might, Guards, Gold Pass, the source sections, the
 * units) are never varied.
 */
const chat_command_texts_js_1 = require("./chat-command-texts.js");
/** The same in every language: the separator of help's list, the shape of a top line, a chat's bullet. */
const NEUTRAL = {
    listSep: [', ', ' | '],
    chatsLine: [(chat) => `- ${chat}`, (chat) => `▸ ${chat}`, (chat) => `· ${chat}`],
    topLine: [
        (r, name, p, c) => `${r}) ${name} ${p} (${c})`,
        (r, name, p, c) => `#${r} ${name} ${p} (${c})`,
    ],
};
exports.COMMAND_TEXT_VARIANTS = {
    en: {
        thisWeek: [(d, n) => `this week, day ${d} of ${n}`, (d, n) => `so far this week (day ${d}/${n})`],
        rankOf: [(r, t) => `rank ${r} of ${t}`, (r, t) => `#${r}/${t}`, (r, t) => `place ${r} of ${t}`],
        today: [(w) => `Today so far: ${w}`, (w) => `Since the reset: ${w}`],
        goalReached: [(g) => `Goal for the week (${g}): reached ✓`, (g) => `✓ Weekly goal of ${g} reached`],
        goalOnPace: [
            (g, p) => `Goal for the week (${g}): on pace ◐, ${p} due by now`,
            (g, p) => `◐ On pace for the weekly goal of ${g} (${p} by now)`,
        ],
        goalBehind: [
            (g, p, r) => `Goal for the week (${g}): behind pace ↓, ${p} due by now · ${r} still to go`,
            (g, p, r) => `↓ Behind pace for the weekly goal of ${g} (${p} by now) · ${r} left`,
        ],
        fromJoin: ['(counted from when you joined)'],
        lastWeek: [(w) => `Previous week: ${w}`, (w) => `The week before: ${w}`],
        topHead: [(n, week) => `Clan top ${n} ${week}`, (n, week) => `Best ${n} ${week}`],
        pointsChests: ['points (chests collected)', 'pts (chests)'],
        you: ['And you', 'Your standing'],
        progressHead: [
            (name, n) => `${name}: the past ${n} weeks (points · rank)`,
            (name, n) => `Last ${n} weeks for ${name} (points · rank)`,
        ],
        notInClanYet: ['before you joined'],
        thisWeekSoFar: ['This week until now', 'Current week'],
        eventsHead: ['Event calendar', 'Events now and next'],
        liveNow: [
            (name, left) => (left ? `Running: ${name}, ${left} left` : `Running: ${name}`),
            (name, left) => (left ? `${name} is on — ends in ${left}` : `${name} is on`),
        ],
        nextUp: [(name, until) => `Coming: ${name} in ${until}`, (name, until) => `${name} starts in ${until}`],
        noEvents: ['The event calendar is empty right now.'],
        calendarDown: ["I can't read the event calendar at the moment. Please try again later."],
        missingHead: [
            (week, n, total) => `${n} of ${total} behind pace ${week}`,
            (week, n, total) => `Under the pace mark ${week}: ${n} of ${total}`,
        ],
        missingPace: [(p, g) => `Due by now: ${p} of ${g}`, (p, g) => `The pace mark is ${p} of ${g} by now`],
        nobodyBehind: [(week) => `Everyone is on pace ${week} ✓`, (week) => `✓ No one is behind pace ${week}`],
        noGoal: ['No weekly goal is set for the clan, so nobody can be behind.'],
        andMore: [(n) => `… plus ${n} more`, (n) => `(+${n} more)`],
        leadersOnly: [(cmd) => `“${cmd}” is for clan leaders only.`, (cmd) => `Sorry, “${cmd}” works only for the clan’s leaders.`],
        notOnBoard: ["You're not on the clan's board yet. Try again after the next scan."],
        counted: [
            (ago, next) => `Last count ${ago} ago${next ? `, next in ${next}` : ''}`,
            (ago, next) => `Figures from the count ${ago} ago${next ? `; the next is in ${next}` : ''}`,
        ],
        countedJustNow: [
            (next) => `Just counted${next ? `, next count in ${next}` : ''}`,
            (next) => `Counted a moment ago${next ? `; the next is in ${next}` : ''}`,
        ],
        scoreLive: [(name, ago) => `${name} is running (standings from ${ago} ago)`, (name, ago) => `${name}, live: standings read ${ago} ago`],
        scoreEnded: [(name, date) => `${name} ended on ${date}`],
        scoreGap: [(gap, rank) => `${gap} short of #${rank}`, (gap, rank) => `#${rank} is ${gap} ahead`],
        scoreNone: ['No score from you in it yet.'],
        noScoredEvent: ['There is no scored event on right now.'],
        siteIs: [
            (site) => `TB Chest Counter, the clan tracker by taulen, is at ${site}: open it in any browser.`,
            (site) => `Open ${site} in your browser: that's TB Chest Counter, the clan tracker by taulen.`,
        ],
        siteUnknown: ['TB Chest Counter, the clan tracker by taulen, is a website. Your clan leaders know its address.'],
        siteCode: ['No account yet? Write "code" here and you get a sign-in code.'],
        siteCodePrivate: ['No account yet? Write "code": the sign-in code comes to you in a private chat.'],
        inactiveHead: [
            (days, n, total) => `${n} of ${total} without a chest for ${days}+ days`,
            (days, n, total) => `Quiet for ${days}+ days (no chest): ${n} of ${total}`,
        ],
        inactiveNone: [(days) => `✓ Nobody has gone ${days} days without a chest`],
        helpHead: [
            'I am TB Chest Counter, the clan tracker by taulen. Send me one of these words:',
            'TB Chest Counter here (the clan tracker by taulen). One word is enough:',
        ],
        helpCode: [(site) => `code: a code to sign in at ${site ?? 'the site'}`, (site) => `code: get your sign-in code for ${site ?? 'the site'}`],
        helpCodePrivate: [(site) => `code: a code to sign in at ${site ?? 'the site'} (it comes privately)`],
        helpLeaders: [(cmds) => `For leaders: ${cmds}`, (cmds) => `Leaders also have: ${cmds}`],
        commandOff: [(cmd) => `“${cmd}” is off in this clan. “help” lists the ones that work.`],
        chatsHead: ['Join these clan chats:', 'The clan’s chats, worth joining:'],
        wealthHead: [(w) => `The clan's wealth: ${w}`, (w) => `Wealth now ${w}`],
        wealthHeld: [(m) => `stuck at ${m}`, (m) => `pinned at the ${m} line`],
        wealthClimbing: [(n, e) => (e ? `on the way to ${n}, ${e} to go at this pace` : `on the way to ${n}`)],
        wealthSliding: [(m, e) => (e ? `falling back toward ${m}, about ${e} left` : `falling back toward ${m}`)],
        wealthPace: [
            (g, n, s, m) => `The chests bring ${g} a day of the ${n} needed to push past ${m} (${s})`,
            (g, n, s, m) => `Pace: ${g} a day from chests vs ${n} to push past ${m} (${s})`,
        ],
        wealthGap: [(gap, c, m) => `Missing to get past ${m}: ${gap} a day, roughly ${c} more chests daily`],
        wealthPoints: [(n, now, goal, d) => `Chest points it takes: ${n} a member each week (the last ${d} days averaged ${now}${goal ? `; the weekly goal is ${goal}` : ''})`],
        wealthKinds: [(l) => `Or with one source only, daily: ${l}`],
        wealthDone: [(m) => `✓ The chests already outpace the decay above ${m}`],
        wealthNoPace: ['No pace to show yet: no chest has been measured.'],
        wealthNotRead: ["The clan's wealth isn't read yet. Try again after the next scan."],
    },
    es: {
        thisWeek: [(d, n) => `esta semana, día ${d} de ${n}`, (d, n) => `en lo que va de semana (día ${d}/${n})`],
        rankOf: [(r, t) => `puesto ${r} de ${t}`, (r, t) => `#${r}/${t}`],
        today: [(w) => `Hoy por ahora: ${w}`, (w) => `Desde el reinicio: ${w}`],
        goalReached: [(g) => `Meta de la semana (${g}): alcanzada ✓`, (g) => `✓ Objetivo semanal de ${g} alcanzado`],
        goalOnPace: [
            (g, p) => `Meta de la semana (${g}): a buen ritmo ◐, ${p} a estas alturas`,
            (g, p) => `◐ A buen ritmo para el objetivo semanal de ${g} (${p} a estas alturas)`,
        ],
        goalBehind: [
            (g, p, r) => `Meta de la semana (${g}): por detrás del ritmo ↓, ${p} a estas alturas · aún faltan ${r}`,
            (g, p, r) => `↓ Por detrás del ritmo del objetivo semanal de ${g} (${p} a estas alturas) · quedan ${r}`,
        ],
        fromJoin: ['(contando desde que te uniste)'],
        lastWeek: [(w) => `Semana anterior: ${w}`, (w) => `La semana pasada: ${w}`],
        topHead: [(n, week) => `Top ${n} del clan ${week}`, (n, week) => `Los ${n} mejores ${week}`],
        pointsChests: ['puntos (cofres conseguidos)', 'pts (cofres)'],
        you: ['Y tú', 'Tu resultado'],
        progressHead: [
            (name, n) => `${name}: las ${n} semanas anteriores (puntos · puesto)`,
            (name, n) => `Últimas ${n} semanas de ${name} (puntos · puesto)`,
        ],
        notInClanYet: ['antes de que te unieras'],
        thisWeekSoFar: ['Semana en curso'],
        eventsHead: ['Calendario de eventos', 'Eventos ahora y próximos'],
        liveNow: [
            (name, left) => (left ? `En curso: ${name}, quedan ${left}` : `En curso: ${name}`),
            (name, left) => (left ? `${name} está activo — termina en ${left}` : `${name} está activo`),
        ],
        nextUp: [(name, until) => `Pronto: ${name} en ${until}`, (name, until) => `${name} empieza en ${until}`],
        noEvents: ['El calendario de eventos está vacío ahora mismo.'],
        calendarDown: ['Ahora mismo no puedo leer el calendario de eventos. Inténtalo más tarde.'],
        missingHead: [
            (week, n, total) => `${n} de ${total} por detrás del ritmo ${week}`,
            (week, n, total) => `Bajo el ritmo ${week}: ${n} de ${total}`,
        ],
        missingPace: [(p, g) => `Lo esperado a estas alturas: ${p} de ${g}`, (p, g) => `El ritmo marca ${p} de ${g} a estas alturas`],
        nobodyBehind: [(week) => `Todos van a buen ritmo ${week} ✓`, (week) => `✓ Nadie va por detrás del ritmo ${week}`],
        noGoal: ['El clan no ha fijado un objetivo semanal: nadie puede ir por detrás.'],
        andMore: [(n) => `(+${n} más)`],
        leadersOnly: [(cmd) => `«${cmd}» es solo para los líderes del clan.`],
        notOnBoard: ['Aún no apareces en la clasificación del clan. Prueba tras el próximo escaneo.'],
        counted: [
            (ago, next) => `Último recuento hace ${ago}${next ? `, el próximo en ${next}` : ''}`,
            (ago, next) => `Cifras del recuento de hace ${ago}${next ? `; el siguiente en ${next}` : ''}`,
        ],
        countedJustNow: [
            (next) => `Recién contados${next ? `, el próximo recuento en ${next}` : ''}`,
            (next) => `Contados hace un momento${next ? `; el siguiente en ${next}` : ''}`,
        ],
        scoreLive: [(name, ago) => `${name} está en curso (clasificación de hace ${ago})`],
        scoreEnded: [(name, date) => `${name} acabó el ${date}`],
        scoreGap: [(gap, rank) => `te faltan ${gap} para el #${rank}`],
        scoreNone: ['Todavía no tienes puntos en este evento.'],
        noScoredEvent: ['No hay ningún evento con puntuación ahora mismo.'],
        siteIs: [(site) => `TB Chest Counter, el tracker del clan de taulen, está en ${site}: ábrelo en cualquier navegador.`],
        siteUnknown: ['TB Chest Counter, el tracker del clan de taulen, es una web. Los líderes del clan saben la dirección.'],
        siteCode: ['¿Sin cuenta todavía? Escribe «code» aquí y recibes un código de acceso.'],
        siteCodePrivate: ['¿Sin cuenta todavía? Escribe «code»: el código de acceso te llega por chat privado.'],
        inactiveHead: [(days, n, total) => `${n} de ${total} sin cofres en ${days}+ días`],
        inactiveNone: [(days) => `✓ Nadie lleva ${days} días sin cofres`],
        helpHead: [
            'Soy TB Chest Counter, el tracker del clan de taulen. Mándame una de estas palabras:',
            'Aquí TB Chest Counter (el tracker del clan de taulen). Basta con una palabra:',
        ],
        helpCode: [(site) => `code: un código para entrar en ${site ?? 'la web'}`],
        helpCodePrivate: [(site) => `code: un código para entrar en ${site ?? 'la web'} (llega en privado)`],
        helpLeaders: [(cmds) => `Para líderes: ${cmds}`],
        commandOff: [(cmd) => `«${cmd}» está desactivado en este clan. «help» muestra los que funcionan.`],
        chatsHead: ['Únete a estos chats del clan:', 'Los chats del clan para unirte:'],
        wealthHead: [(w) => `La riqueza del clan: ${w}`],
        wealthHeld: [(m) => `atascada en ${m}`],
        wealthClimbing: [(n, e) => (e ? `camino de ${n}, faltan unos ${e}` : `camino de ${n}`)],
        wealthSliding: [(m, e) => (e ? `cayendo hacia ${m}, en unos ${e}` : `cayendo hacia ${m}`)],
        wealthPace: [(g, n, s, m) => `Ritmo: ${g} al día de cofres frente a ${n} para superar ${m} (${s})`],
        wealthGap: [(gap, c, m) => `Para pasar de ${m} faltan ${gap} al día, unos ${c} cofres más cada día`],
        wealthPoints: [(n, now, goal, d) => `Hacen falta ${n} puntos por miembro cada semana (en los últimos ${d} días: ${now}${goal ? `; objetivo semanal ${goal}` : ''})`],
        wealthKinds: [(l) => `O con una sola fuente, cada día: ${l}`],
        wealthDone: [(m) => `✓ Los cofres ya superan la pérdida por encima de ${m}`],
        wealthNoPace: ['Todavía no hay ritmo: ningún cofre medido.'],
        wealthNotRead: ['Todavía no se ha leído la riqueza del clan. Prueba tras el próximo escaneo.'],
    },
    fr: {
        thisWeek: [(d, n) => `cette semaine, jour ${d} sur ${n}`, (d, n) => `depuis le début de la semaine (jour ${d}/${n})`],
        rankOf: [(r, t) => `rang ${r} sur ${t}`, (r, t) => `#${r}/${t}`],
        today: [(w) => `Aujourd’hui pour l’instant : ${w}`, (w) => `Depuis la réinitialisation : ${w}`],
        goalReached: [(g) => `Objectif de la semaine (${g}) : atteint ✓`, (g) => `✓ Objectif hebdo de ${g} atteint`],
        goalOnPace: [
            (g, p) => `Objectif de la semaine (${g}) : dans le rythme ◐, ${p} attendus à ce stade`,
            (g, p) => `◐ Dans le rythme pour l’objectif hebdo de ${g} (${p} à ce stade)`,
        ],
        goalBehind: [
            (g, p, r) => `Objectif de la semaine (${g}) : en retard sur le rythme ↓, ${p} attendus à ce stade · encore ${r} à faire`,
            (g, p, r) => `↓ En retard sur le rythme de l’objectif hebdo de ${g} (${p} à ce stade) · reste ${r}`,
        ],
        fromJoin: ['(compté depuis votre arrivée)'],
        lastWeek: [(w) => `Semaine précédente : ${w}`, (w) => `La semaine passée : ${w}`],
        topHead: [(n, week) => `Top ${n} du clan ${week}`, (n, week) => `Les ${n} meilleurs ${week}`],
        pointsChests: ['points (coffres récupérés)', 'pts (coffres)'],
        you: ['Et vous', 'Pour vous'],
        progressHead: [
            (name, n) => `${name} : les ${n} semaines passées (points · rang)`,
            (name, n) => `Les ${n} dernières semaines de ${name} (points · rang)`,
        ],
        notInClanYet: ['avant votre arrivée'],
        thisWeekSoFar: ['Semaine en cours'],
        eventsHead: ['Calendrier des événements', 'Événements en cours et à venir'],
        liveNow: [
            (name, left) => (left ? `En ce moment : ${name}, encore ${left}` : `En ce moment : ${name}`),
            (name, left) => (left ? `${name} est ouvert — fin dans ${left}` : `${name} est ouvert`),
        ],
        nextUp: [(name, until) => `Bientôt : ${name} dans ${until}`, (name, until) => `${name} commence dans ${until}`],
        noEvents: ['Le calendrier des événements est vide pour le moment.'],
        calendarDown: ['Je ne peux pas lire le calendrier des événements pour l’instant. Réessayez plus tard.'],
        missingHead: [
            (week, n, total) => `${n} sur ${total} en retard sur le rythme ${week}`,
            (week, n, total) => `Sous le rythme ${week} : ${n} sur ${total}`,
        ],
        missingPace: [(p, g) => `Attendu à ce stade : ${p} sur ${g}`, (p, g) => `Le rythme est à ${p} sur ${g} à ce stade`],
        nobodyBehind: [(week) => `Tout le monde est dans le rythme ${week} ✓`, (week) => `✓ Personne n’est en retard sur le rythme ${week}`],
        noGoal: ['Aucun objectif hebdo n’est fixé pour le clan : personne ne peut être en retard.'],
        andMore: [(n) => `(+${n} de plus)`],
        leadersOnly: [(cmd) => `« ${cmd} » est réservé aux chefs du clan.`],
        notOnBoard: ['Vous n’apparaissez pas encore au classement du clan. Réessayez après le prochain scan.'],
        counted: [
            (ago, next) => `Dernier comptage il y a ${ago}${next ? `, le prochain dans ${next}` : ''}`,
            (ago, next) => `Chiffres du comptage d’il y a ${ago}${next ? ` ; le suivant dans ${next}` : ''}`,
        ],
        countedJustNow: [
            (next) => `Tout juste comptés${next ? `, prochain comptage dans ${next}` : ''}`,
            (next) => `Comptés il y a un instant${next ? ` ; le suivant dans ${next}` : ''}`,
        ],
        scoreLive: [(name, ago) => `${name} est en cours (classement d’il y a ${ago})`],
        scoreEnded: [(name, date) => `${name} s’est terminé le ${date}`],
        scoreGap: [(gap, rank) => `il vous manque ${gap} pour le #${rank}`],
        scoreNone: ['Pas encore de score de votre part dans cet événement.'],
        noScoredEvent: ['Aucun événement à score n’est en cours.'],
        siteIs: [(site) => `TB Chest Counter, le tracker de clan de taulen, se trouve sur ${site} : ouvrez-le dans n’importe quel navigateur.`],
        siteUnknown: ['TB Chest Counter, le tracker de clan de taulen, est un site web. Les chefs du clan en connaissent l’adresse.'],
        siteCode: ['Pas encore de compte ? Écrivez « code » ici pour recevoir un code de connexion.'],
        siteCodePrivate: ['Pas encore de compte ? Écrivez « code » : le code de connexion arrive en message privé.'],
        inactiveHead: [(days, n, total) => `${n} sur ${total} sans coffre depuis ${days}+ jours`],
        inactiveNone: [(days) => `✓ Personne n’est resté ${days} jours sans coffre`],
        helpHead: [
            'Je suis TB Chest Counter, le tracker de clan de taulen. Envoyez-moi un de ces mots :',
            'Ici TB Chest Counter (le tracker de clan de taulen). Un seul mot suffit :',
        ],
        helpCode: [(site) => `code : un code pour vous connecter sur ${site ?? 'le site'}`],
        helpCodePrivate: [(site) => `code : un code pour vous connecter sur ${site ?? 'le site'} (envoyé en privé)`],
        helpLeaders: [(cmds) => `Pour les chefs : ${cmds}`],
        commandOff: [(cmd) => `« ${cmd} » est désactivé dans ce clan. « help » liste celles qui marchent.`],
        chatsHead: ['Rejoignez ces chats du clan :', 'Les chats du clan à rejoindre :'],
        wealthHead: [(w) => `La richesse du clan : ${w}`],
        wealthHeld: [(m) => `coincée à ${m}`],
        wealthClimbing: [(n, e) => (e ? `vers ${n}, environ ${e} à ce rythme` : `vers ${n}`)],
        wealthSliding: [(m, e) => (e ? `retombe vers ${m}, environ ${e}` : `retombe vers ${m}`)],
        wealthPace: [(g, n, s, m) => `Rythme : ${g} par jour des coffres contre ${n} pour dépasser ${m} (${s})`],
        wealthGap: [(gap, c, m) => `Pour passer ${m}, il manque ${gap} par jour, environ ${c} coffres de plus chaque jour`],
        wealthPoints: [(n, now, goal, d) => `Il faut ${n} points par membre chaque semaine (sur les ${d} derniers jours : ${now}${goal ? ` ; objectif hebdomadaire ${goal}` : ''})`],
        wealthKinds: [(l) => `Ou une seule source, chaque jour : ${l}`],
        wealthDone: [(m) => `✓ Les coffres dépassent déjà la perte au-dessus de ${m}`],
        wealthNoPace: ['Aucun rythme pour l’instant : aucun coffre mesuré.'],
        wealthNotRead: ['La richesse du clan n’est pas encore lue. Réessayez après le prochain scan.'],
    },
    ru: {
        thisWeek: [(d, n) => `на этой неделе, день ${d} из ${n}`, (d, n) => `за эту неделю (день ${d}/${n})`],
        rankOf: [(r, t) => `место ${r} из ${t}`, (r, t) => `#${r}/${t}`],
        today: [(w) => `Сегодня пока: ${w}`, (w) => `С момента сброса: ${w}`],
        goalReached: [(g) => `Цель недели (${g}): достигнута ✓`, (g) => `✓ Недельная цель ${g} достигнута`],
        goalOnPace: [
            (g, p) => `Цель недели (${g}): в темпе ◐, к этому моменту нужно ${p}`,
            (g, p) => `◐ В темпе к недельной цели ${g} (${p} к этому моменту)`,
        ],
        goalBehind: [
            (g, p, r) => `Цель недели (${g}): отставание от темпа ↓, к этому моменту нужно ${p} · ещё ${r}`,
            (g, p, r) => `↓ Отставание от темпа к недельной цели ${g} (${p} к этому моменту) · осталось ${r}`,
        ],
        fromJoin: ['(считая с вашего вступления)'],
        lastWeek: [(w) => `Предыдущая неделя: ${w}`, (w) => `На прошлой неделе: ${w}`],
        topHead: [(n, week) => `Топ-${n} клана ${week}`, (n, week) => `Лучшие ${n} ${week}`],
        pointsChests: ['очки (собрано сундуков)', 'очки (число сундуков)'],
        you: ['А вы', 'Ваш результат'],
        progressHead: [
            (name, n) => `${name}: прошедшие ${n} ${(0, chat_command_texts_js_1.pluralWord)('ru-RU', n, chat_command_texts_js_1.RU_WEEKS)} (очки · место)`,
            (name, n) => `Последние ${n} ${(0, chat_command_texts_js_1.pluralWord)('ru-RU', n, chat_command_texts_js_1.RU_WEEKS)} у ${name} (очки · место)`,
        ],
        notInClanYet: ['до вашего вступления'],
        thisWeekSoFar: ['Текущая неделя'],
        eventsHead: ['Календарь событий', 'События сейчас и скоро'],
        liveNow: [
            (name, left) => (left ? `Идёт: ${name}, осталось ${left}` : `Идёт: ${name}`),
            (name, left) => (left ? `${name} — уже идёт, конец через ${left}` : `${name} — уже идёт`),
        ],
        nextUp: [(name, until) => `Скоро: ${name} через ${until}`, (name, until) => `${name} начнётся через ${until}`],
        noEvents: ['Календарь событий сейчас пуст.'],
        calendarDown: ['Не получается прочитать календарь событий. Попробуйте позже.'],
        missingHead: [
            (week, n, total) => `${n} из ${total} отстают от темпа ${week}`,
            (week, n, total) => `Ниже темпа ${week}: ${n} из ${total}`,
        ],
        missingPace: [(p, g) => `Нужно к этому моменту: ${p} из ${g}`, (p, g) => `Темп сейчас: ${p} из ${g}`],
        nobodyBehind: [(week) => `Все в темпе ${week} ✓`, (week) => `✓ Никто не отстаёт от темпа ${week}`],
        noGoal: ['Недельная цель клана не задана — отстающих быть не может.'],
        andMore: [(n) => `(+ещё ${n})`],
        leadersOnly: [(cmd) => `«${cmd}» — команда только для руководства клана.`],
        notOnBoard: ['Вас пока нет в рейтинге клана. Попробуйте после следующего сканирования.'],
        counted: [
            (ago, next) => `Последний подсчёт ${ago} назад${next ? `, следующий через ${next}` : ''}`,
            (ago, next) => `Данные подсчёта ${ago} назад${next ? `; следующий через ${next}` : ''}`,
        ],
        countedJustNow: [
            (next) => `Только что посчитано${next ? `, следующий подсчёт через ${next}` : ''}`,
            (next) => `Подсчёт был только что${next ? `; следующий через ${next}` : ''}`,
        ],
        scoreLive: [(name, ago) => `${name} идёт (рейтинг ${ago} назад)`],
        scoreEnded: [(name, date) => `${name} закончилось ${date}`],
        scoreGap: [(gap, rank) => `до #${rank} не хватает ${gap}`],
        scoreNone: ['Очков в этом событии у вас пока нет.'],
        noScoredEvent: ['Событий с очками сейчас нет.'],
        siteIs: [(site) => `TB Chest Counter, трекер клана от taulen, находится на ${site}: откройте в любом браузере.`],
        siteUnknown: ['TB Chest Counter, трекер клана от taulen, — это сайт. Адрес знает руководство клана.'],
        siteCode: ['Аккаунта ещё нет? Напишите сюда «code» — получите код для входа.'],
        siteCodePrivate: ['Аккаунта ещё нет? Напишите «code» — код для входа придёт в личный чат.'],
        inactiveHead: [(days, n, total) => `${n} из ${total} без сундуков ${days}+ дн.`],
        inactiveNone: [(days) => `✓ Никто не провёл ${days} дн. без сундука`],
        helpHead: [
            'Я — TB Chest Counter, трекер клана от taulen. Пришлите мне одно из этих слов:',
            'На связи TB Chest Counter (трекер клана от taulen). Достаточно одного слова:',
        ],
        helpCode: [(site) => `code: код, чтобы войти на ${site ?? 'сайт'}`],
        helpCodePrivate: [(site) => `code: код для входа на ${site ?? 'сайт'} (придёт в личный чат)`],
        helpLeaders: [(cmds) => `Для руководства: ${cmds}`],
        commandOff: [(cmd) => `«${cmd}» в этом клане отключена. «help» покажет, что работает.`],
        chatsHead: ['Вступайте в эти чаты клана:', 'Чаты клана, куда стоит вступить:'],
        wealthHead: [(w) => `Богатство клана сейчас: ${w}`],
        wealthHeld: [(m) => `держится на ${m}`],
        wealthClimbing: [(n, e) => (e ? `идёт к ${n}, осталось примерно ${e}` : `идёт к ${n}`)],
        wealthSliding: [(m, e) => (e ? `падает к ${m}, примерно ${e}` : `падает к ${m}`)],
        wealthPace: [(g, n, s, m) => `Темп: ${g} в день от сундуков против ${n}, чтобы пробить ${m} (${s})`],
        wealthGap: [(gap, c, m) => `До прорыва выше ${m} не хватает ${gap} в день, примерно ${c} сундуков ежедневно`],
        wealthPoints: [(n, now, goal, d) => `Требуется ${n} очков на участника каждую неделю (последние ${d} дн.: ${now}${goal ? `; цель недели ${goal}` : ''})`],
        wealthKinds: [(l) => `Или одним источником, ежедневно: ${l}`],
        wealthDone: [(m) => `✓ Сундуки уже обгоняют потерю выше ${m}`],
        wealthNoPace: ['Темпа ещё нет: сундуки не измерены.'],
        wealthNotRead: ['Богатство клана пока не прочитано. Попробуйте после следующего сканирования.'],
    },
    de: {
        thisWeek: [(d, n) => `diese Woche, Tag ${d} von ${n}`, (d, n) => `bisher diese Woche (Tag ${d}/${n})`],
        rankOf: [(r, t) => `Platz ${r} von ${t}`, (r, t) => `#${r}/${t}`],
        today: [(w) => `Heute bisher: ${w}`, (w) => `Seit dem Reset: ${w}`],
        goalReached: [(g) => `Ziel der Woche (${g}): erreicht ✓`, (g) => `✓ Wochenziel von ${g} erreicht`],
        goalOnPace: [
            (g, p) => `Ziel der Woche (${g}): im Plan ◐, ${p} bis jetzt fällig`,
            (g, p) => `◐ Im Plan fürs Wochenziel von ${g} (${p} bis jetzt)`,
        ],
        goalBehind: [
            (g, p, r) => `Ziel der Woche (${g}): hinter dem Plan ↓, ${p} bis jetzt fällig · noch ${r} offen`,
            (g, p, r) => `↓ Hinter dem Plan fürs Wochenziel von ${g} (${p} bis jetzt) · noch ${r}`,
        ],
        fromJoin: ['(gezählt ab deinem Beitritt)'],
        lastWeek: [(w) => `Vorwoche: ${w}`, (w) => `In der letzten Woche: ${w}`],
        topHead: [(n, week) => `Clan-Top ${n} ${week}`, (n, week) => `Die besten ${n} ${week}`],
        pointsChests: ['Punkte (gesammelte Truhen)', 'Pkt. (Truhen)'],
        you: ['Und du', 'Dein Stand'],
        progressHead: [
            (name, n) => `${name}: die vergangenen ${n} Wochen (Punkte · Platz)`,
            (name, n) => `Letzte ${n} Wochen von ${name} (Punkte · Platz)`,
        ],
        notInClanYet: ['vor deinem Beitritt'],
        thisWeekSoFar: ['Laufende Woche'],
        eventsHead: ['Eventkalender', 'Events jetzt und demnächst'],
        liveNow: [
            (name, left) => (left ? `Läuft: ${name}, noch ${left}` : `Läuft: ${name}`),
            (name, left) => (left ? `${name} läuft — Ende in ${left}` : `${name} läuft`),
        ],
        nextUp: [(name, until) => `Demnächst: ${name} in ${until}`, (name, until) => `${name} startet in ${until}`],
        noEvents: ['Der Eventkalender ist gerade leer.'],
        calendarDown: ['Ich kann den Eventkalender gerade nicht lesen. Versuch es später noch einmal.'],
        missingHead: [
            (week, n, total) => `${n} von ${total} hinter dem Plan ${week}`,
            (week, n, total) => `Unter dem Soll ${week}: ${n} von ${total}`,
        ],
        missingPace: [(p, g) => `Fällig bis jetzt: ${p} von ${g}`, (p, g) => `Das Soll liegt bei ${p} von ${g}`],
        nobodyBehind: [(week) => `Alle sind ${week} im Plan ✓`, (week) => `✓ Niemand ist ${week} hinter dem Plan`],
        noGoal: ['Für den Clan ist kein Wochenziel gesetzt, also kann niemand hinten liegen.'],
        andMore: [(n) => `(+${n} weitere)`],
        leadersOnly: [(cmd) => `„${cmd}“ ist nur für die Clanführung.`],
        notOnBoard: ['Du stehst noch nicht in der Clan-Rangliste. Versuch es nach dem nächsten Scan.'],
        counted: [
            (ago, next) => `Letzte Zählung vor ${ago}${next ? `, die nächste in ${next}` : ''}`,
            (ago, next) => `Stand der Zählung vor ${ago}${next ? `; nächste in ${next}` : ''}`,
        ],
        countedJustNow: [
            (next) => `Eben gezählt${next ? `, nächste Zählung in ${next}` : ''}`,
            (next) => `Gerade erst gezählt${next ? `; die nächste in ${next}` : ''}`,
        ],
        scoreLive: [(name, ago) => `${name} läuft (Rangliste von vor ${ago})`],
        scoreEnded: [(name, date) => `${name} endete am ${date}`],
        scoreGap: [(gap, rank) => `${gap} fehlen bis #${rank}`],
        scoreNone: ['Von dir gibt es in diesem Event noch keine Punkte.'],
        noScoredEvent: ['Im Moment läuft kein Event mit Punkten.'],
        siteIs: [(site) => `TB Chest Counter, der Clan-Tracker von taulen, ist unter ${site} zu finden: einfach im Browser öffnen.`],
        siteUnknown: ['TB Chest Counter, der Clan-Tracker von taulen, ist eine Website. Die Clanführung kennt die Adresse.'],
        siteCode: ['Noch kein Konto? Schreib hier „code“ und du bekommst einen Anmeldecode.'],
        siteCodePrivate: ['Noch kein Konto? Schreib „code“, der Anmeldecode kommt per Privatchat.'],
        inactiveHead: [(days, n, total) => `${n} von ${total} ohne Truhe seit ${days}+ Tagen`],
        inactiveNone: [(days) => `✓ Niemand war ${days} Tage ohne Truhe`],
        helpHead: [
            'Ich bin TB Chest Counter, der Clan-Tracker von taulen. Schick mir eines dieser Wörter:',
            'Hier ist TB Chest Counter (der Clan-Tracker von taulen). Ein Wort genügt:',
        ],
        helpCode: [(site) => `code: ein Code zum Anmelden auf ${site ?? 'der Website'}`],
        helpCodePrivate: [(site) => `code: ein Code zum Anmelden auf ${site ?? 'der Website'} (kommt privat)`],
        helpLeaders: [(cmds) => `Für die Clanführung: ${cmds}`],
        commandOff: [(cmd) => `„${cmd}“ ist in diesem Clan aus. „help“ zeigt, was geht.`],
        chatsHead: ['Tritt diesen Clan-Chats bei:', 'Die Chats des Clans zum Beitreten:'],
        wealthHead: [(w) => `Wohlstand des Clans: ${w}`],
        wealthHeld: [(m) => `steckt bei ${m} fest`],
        wealthClimbing: [(n, e) => (e ? `auf dem Weg zu ${n}, noch rund ${e}` : `auf dem Weg zu ${n}`)],
        wealthSliding: [(m, e) => (e ? `sinkt zurück auf ${m}, in rund ${e}` : `sinkt zurück auf ${m}`)],
        wealthPace: [(g, n, s, m) => `Tempo: ${g} pro Tag aus Truhen gegen ${n}, um ${m} zu durchbrechen (${s})`],
        wealthGap: [(gap, c, m) => `Bis über ${m} fehlen ${gap} pro Tag, rund ${c} Truhen mehr täglich`],
        wealthPoints: [(n, now, goal, d) => `Es braucht ${n} Punkte pro Mitglied jede Woche (in den letzten ${d} Tagen: ${now}${goal ? `; Wochenziel ${goal}` : ''})`],
        wealthKinds: [(l) => `Oder nur mit einer Quelle, täglich: ${l}`],
        wealthDone: [(m) => `✓ Die Truhen überholen den Verfall über ${m} schon`],
        wealthNoPace: ['Noch kein Tempo: keine Truhe gemessen.'],
        wealthNotRead: ['Der Clan-Wohlstand ist noch nicht gelesen. Versuche es nach dem nächsten Scan.'],
    },
};
/** Every wording of one line in `lang`: the first one (chat-command-texts.ts), then the others. */
function wordingsOf(lang, key) {
    const base = chat_command_texts_js_1.COMMAND_TEXTS[lang] ?? chat_command_texts_js_1.COMMAND_TEXTS.en;
    const more = (v) => v[key] ?? [];
    return [base[key], ...more(exports.COMMAND_TEXT_VARIANTS[lang] ?? {}), ...more(NEUTRAL)];
}
/**
 * The texts of one version of a reply in `lang`: each line's wording drawn
 * with `rand` (0 ≤ rand() < 1), once for the whole reply. Without `rand`, the
 * first wording of every line (chat-command-texts.ts).
 */
function commandTexts(lang, rand) {
    const base = chat_command_texts_js_1.COMMAND_TEXTS[lang] ?? chat_command_texts_js_1.COMMAND_TEXTS.en;
    if (!rand)
        return base;
    const out = { ...base };
    const keys = new Set([...Object.keys(exports.COMMAND_TEXT_VARIANTS[lang] ?? {}), ...Object.keys(NEUTRAL)]);
    for (const key of keys) {
        const all = wordingsOf(lang, key);
        out[key] = all[Math.min(all.length - 1, Math.floor(rand() * all.length))];
    }
    return out;
}
//# sourceMappingURL=chat-command-variants.js.map