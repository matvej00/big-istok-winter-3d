import { CREDITS_LIST } from './data/credits';

const grid = document.getElementById('credits-grid');
if (grid) {
  for (const item of CREDITS_LIST) {
    const card = document.createElement('article');
    card.className = 'card';

    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = item.category;

    const h2 = document.createElement('h2');
    h2.textContent = item.name;

    const author = document.createElement('p');
    author.className = 'meta';
    author.innerHTML = '<strong>Автор:</strong> ';
    author.append(document.createTextNode(item.author));

    const lic = document.createElement('p');
    lic.className = 'meta';
    lic.innerHTML = '<strong>Лицензия:</strong> ';
    const licLink = document.createElement('a');
    licLink.href = item.licenseUrl;
    licLink.target = '_blank';
    licLink.rel = 'noopener';
    licLink.textContent = item.license;
    lic.append(licLink);

    const notes = document.createElement('p');
    notes.className = 'meta';
    notes.textContent = item.notes;

    const links = document.createElement('div');
    links.className = 'links';
    const src = document.createElement('a');
    src.href = item.sourceUrl;
    src.target = '_blank';
    src.rel = 'noopener';
    src.textContent = 'Источник ↗';
    links.append(src);

    card.append(badge, h2, author, lic, notes, links);
    grid.append(card);
  }
}
