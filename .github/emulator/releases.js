const p = require('../../server/services/saavnProvider');
p.getNewReleases(40, 'tamil').then((t) => {
  console.log('LIVE count', t.length, 'years', t.map((x) => x.year).join(','));
  t.slice(0, 12).forEach((x) => console.log('LIVE', x.year, x.title, '|', x.album));
});
