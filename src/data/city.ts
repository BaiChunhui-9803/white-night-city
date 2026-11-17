export type PlaceId = 'about' | 'research' | 'projects' | 'notes' | 'updates' | 'links';

export interface ContentCard {
  label: string;
  title: string;
  text: string;
  tags?: string[];
  href?: string;
  linkText?: string;
}

export interface CityPlace {
  id: PlaceId;
  number: string;
  name: string;
  english: string;
  category: string;
  icon: string;
  accent: string;
  summary: string;
  introduction: string;
  cards: ContentCard[];
}

// 个人资料集中在这里维护。尚未确认的身份、学校、研究方向和外部地址不代填。
export const profile = {
  name: 'White Night',
  chineseName: '白夜',
  cityName: '白夜城',
  englishCityName: 'White Night City',
  description: '把研究、作品与日常，收进一座慢慢生长的小城。',
  github: '',
  email: '',
  scholar: '',
};

export const places: CityPlace[] = [
  {
    id: 'about', number: '01', name: '白夜小屋', english: 'ABOUT ME', category: '关于白夜', icon: 'home', accent: '#c87856',
    summary: '先认识一下，这座小城的主人。',
    introduction: '你好，我是白夜。这里是我的个人主页，也是一些想法、作品和日常片段暂时落脚的地方。很高兴在这里遇见你。',
    cards: [
      { label: 'HELLO, WORLD', title: '在这里，保持好奇。', text: '我想用一座小城，慢慢整理自己关心的问题、亲手做过的东西，以及值得留下来的文字。你可以随意浏览，也可以从一个感兴趣的街区开始。' },
      { label: 'A LITTLE MORE', title: '故事还在写。', text: '更完整的个人介绍、经历与联系方式正在整理。先留一扇开着的门，等故事一点一点填满这里。', tags: ['研究与思考', '项目与创造', '文字与日常'] },
    ],
  },
  {
    id: 'research', number: '02', name: '好奇研究所', english: 'RESEARCH', category: '研究与论文', icon: 'research', accent: '#698d86',
    summary: '从一个问题出发，走向更远的地方。',
    introduction: '这里留给值得反复追问的问题，以及在探索过程中逐渐清晰的想法。研究方向、论文与学术成果会在整理后陆续放进来。',
    cards: [
      { label: 'RESEARCH INTERESTS', title: '研究兴趣', text: '具体研究方向待补充。这里将介绍关心的问题、正在探索的方法，以及希望解决的实际挑战。', tags: ['待补充'] },
      { label: 'SELECTED PUBLICATIONS', title: '论文与学术成果', text: '论文列表正在整理。后续每项成果会附上摘要、论文链接、代码或其他公开材料。', tags: ['整理中'] },
    ],
  },
  {
    id: 'projects', number: '03', name: '造物工坊', english: 'PROJECTS', category: '项目与作品', icon: 'projects', accent: '#b58b49',
    summary: '把脑海里的小小念头，做成真实的东西。',
    introduction: '想法在这里落地。无论是认真完成的项目，还是周末偶然开始的小实验，都可以拥有一张自己的工作台。',
    cards: [
      { label: '2026 · IN PROGRESS', title: '白夜城 · White Night City', text: '你正在浏览的这座小城。用一张二维地图连接个人介绍、研究、项目、笔记和日常，尝试让个人主页多一点温度。', tags: ['个人主页', '2D 城市', '持续生长'], href: '/', linkText: '回到城市地图' },
      { label: 'NEXT UP', title: '给下一个想法留个位置', text: '更多项目会在完成整理后出现。这里会记录它们为什么开始、怎样实现，以及最终学到了什么。' },
    ],
  },
  {
    id: 'notes', number: '04', name: '纸页书屋', english: 'NOTEBOOK', category: '笔记与随想', icon: 'notes', accent: '#af797f',
    summary: '一些发现，一些思考，一些不想忘记的瞬间。',
    introduction: '把还没完全想明白的事写下来，也把突然看见的光留住。这里收集学习笔记、读书记录、想法草稿和偶尔的长一点的文字。',
    cards: [
      { label: '2026.11.17 · 建城手记', title: '白夜城的第一盏灯', text: '从一个个人主页开始，给研究、作品和日常找到各自的位置。关于这座小城为什么出现，以及它可以慢慢长成什么样。', tags: ['关于本站', '开始'], href: '/notes/first-light/', linkText: '翻开这一页' },
    ],
  },
  {
    id: 'updates', number: '05', name: '街角告示板', english: 'UPDATES', category: '近况与动态', icon: 'updates', accent: '#8f9771',
    summary: '看看最近，这座城里发生了什么。',
    introduction: '不一定每件事都值得写一篇长文章，但有些小小的进展，值得在街角贴一张纸。',
    cards: [
      { label: '2026.11.17 · 城市日志', title: '白夜城，第一次亮灯。', text: '小城的第一版地图已经展开。六个街区先落了地，关于它们的内容会慢慢补全。欢迎成为这座城最早的一批访客。', tags: ['本站更新'] },
    ],
  },
  {
    id: 'links', number: '06', name: '远行车站', english: 'ELSEWHERE', category: '链接与联系', icon: 'links', accent: '#7c8ca5',
    summary: '从这里出发，去其他地方再见。',
    introduction: '小城之外，还有一些值得互相连接的地方。代码、学术资料和通信地址会集中放在这里。',
    cards: [
      { label: 'GITHUB', title: '代码与开源', text: profile.github ? '公开项目与代码仓库。' : 'GitHub 个人主页地址待补充。', ...(profile.github ? { href: profile.github, linkText: '前往 GitHub' } : {}) },
      { label: 'GET IN TOUCH', title: '保持联系', text: profile.email ? profile.email : '联系邮箱与其他公开资料稍后补充。', ...(profile.email ? { href: `mailto:${profile.email}`, linkText: '写一封邮件' } : {}) },
    ],
  },
];

export const getPlace = (id: string) => places.find((place) => place.id === id);
