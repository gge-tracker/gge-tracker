export interface ExternalLink {
  label: string;
  url: string;
  iconClass: string;
}

export const EXTERNAL_LINKS: readonly ExternalLink[] = [
  {
    label: 'empire-rankings.io',
    url: 'https://danadum.github.io/empire-rankings/?utm_source=ggetracker',
    iconClass: 'fa-solid fa-crown',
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
