import { NavigationStatusSource } from './navigation-status';

export interface SiteNavigationItem {
  label: string;
  id?: string;
  url?: string;
  iconUrl?: string;
  iconClass?: string;
  status?: NavigationStatusSource;
}

export interface SiteNavigationSection {
  title?: string;
  items: SiteNavigationItem[];
}

export const HOME_ROUTE = '/';

export const SITE_NAVIGATION: readonly SiteNavigationSection[] = [
  {
    items: [{ label: 'Accueil', id: HOME_ROUTE, iconUrl: '/assets/tools/home.webp' }],
  },
  {
    title: 'Joueurs et alliances',
    items: [
      { label: 'Joueurs', id: 'players', iconUrl: '/assets/tools/players.webp' },
      { label: 'Alliances', id: 'alliances', iconUrl: '/assets/tools/alliances.webp' },
      { label: 'Changements de nom', id: 'renames', iconUrl: '/assets/tools/renames.webp' },
      { label: 'Mouvements', id: 'movements', iconUrl: '/assets/tools/movements.webp' },
      { label: 'Comparer', id: 'compare', iconUrl: '/assets/tools/ranking.webp' },
    ],
  },
  {
    title: 'Carte et combat',
    items: [
      { label: 'Îles orageuses', id: 'storm-tracker', iconUrl: '/assets/storm-tracker/fort.png', status: 'storm' },
      { label: 'Forteresses', id: 'dungeons', iconUrl: '/assets/tools/fortresses.webp', status: 'fortress' },
      { label: 'Châteaux', id: 'castles', iconUrl: '/assets/tools/castles.webp', status: 'realtime' },
      { label: 'Cartographie', id: 'map', iconUrl: '/assets/tools/cartography.webp' },
    ],
  },
  {
    title: 'Événements',
    items: [
      { label: 'Tournoi de la Faille', id: 'rift-raid', iconUrl: '/assets/tools/rift.webp', status: 'rift_raid' },
      { label: 'Classement des aigues-marines', id: 'stormy-isles', iconUrl: '/assets/tools/aquamarine.webp' },
      {
        label: 'Le Grand Tournoi',
        id: 'grand-tournament',
        iconUrl: '/assets/tools/gt.webp',
        status: 'grand_tournament',
      },
      { label: 'Seuils des événements', id: 'event-thresholds', iconUrl: '/assets/event-logo-id-46.png' },
      { label: 'Scores finaux', id: 'events', iconUrl: '/assets/tools/events.webp' },
      { label: 'Ligue du royaume', id: 'kingdoms-league', iconUrl: '/assets/tools/kleague.webp' },
      {
        label: 'temp_server_name_tooltip',
        id: 'live/outer-realms',
        iconUrl: '/assets/tools/or.webp',
        status: 'outer_realms',
      },
      { label: 'Classements en direct', id: 'realtime', iconUrl: '/assets/event-logo-id-44.png', status: 'realtime' },
      { label: 'Roue des richesses inimaginables', id: 'woa', iconUrl: '/assets/tools/woa.webp' },
    ],
  },
  {
    title: 'Autres outils',
    items: [
      { label: 'Statistiques', id: 'statistics', iconUrl: '/assets/tools/stats.webp' },
      { label: 'Offres', id: 'offers', iconUrl: '/assets/tools/shop.webp' },
      { label: 'Qui est-ce ?', id: 'guess', iconUrl: '/assets/tools/guess.webp' },
    ],
  },
];

export const EXTERNAL_LINKS: readonly SiteNavigationItem[] = [
  {
    label: 'empire-rankings.io',
    url: 'https://danadum.github.io/empire-rankings/?utm_source=ggetracker',
    iconUrl: '/assets/tools/empire-rankings.webp',
  },
  {
    label: 'GGE Assistant',
    url: 'https://top.gg/bot/1472309793065533493?utm_source=ggetracker',
    iconClass: 'fa-brands fa-discord',
  },
  {
    label: 'Community Hub',
    url: 'https://communityhub.goodgamestudios.com/?utm_source=ggetracker',
    iconClass: 'fa-solid fa-newspaper',
  },
  {
    label: 'Generals Forum',
    url: 'https://generalsforum.com/?utm_source=ggetracker',
    iconClass: 'fa-solid fa-graduation-cap',
  },
];
