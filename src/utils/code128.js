// Code 128 (jeux B et C) : accepte n'importe quel code ASCII imprimable.
// Utilisé en repli quand le code d'un article n'est pas un EAN-13 valide
// (anciens codes internes de 8 chiffres, codes fabricant de 12 chiffres, etc.).
// La douchette lit la même chaîne que celle enregistrée sur l'article.

const MOTIFS = [
  '212222','222122','222221','121223','121322','131222','122213','122312','132212','221213',
  '221312','231212','112232','122132','122231','113222','123122','123221','223211','221132',
  '221231','213212','223112','312131','311222','321122','321221','312212','322112','322211',
  '212123','212321','232121','111323','131123','131321','112313','132113','132311','211313',
  '231113','231311','112133','112331','132131','113123','113321','133121','313121','211331',
  '231131','213113','213311','213131','311123','311321','331121','312113','312311','332111',
  '314111','221411','431111','111224','111422','121124','121421','141122','141221','112214',
  '112412','122114','122411','142112','142211','241211','221114','413111','241112','134111',
  '111242','121142','121241','114212','124112','124211','411212','421112','421211','212141',
  '214121','412121','111143','111341','131141','114113','114311','411113','411311','113141',
  '114131','311141','411131','211412','211214','211232','2331112',
];
const START_B = 104;
const START_C = 105;
const STOP = 106;

function symboles(code) {
  const texte = String(code);
  if (!texte.length || !/^[\x20-\x7e]+$/.test(texte)) {
    throw new Error('Caractères non pris en charge pour un code-barres.');
  }
  const out = [];
  if (/^\d+$/.test(texte) && texte.length % 2 === 0) {
    out.push(START_C);
    for (let i = 0; i < texte.length; i += 2) out.push(Number(texte.slice(i, i + 2)));
  } else {
    out.push(START_B);
    for (const c of texte) out.push(c.charCodeAt(0) - 32);
  }
  let somme = out[0];
  for (let i = 1; i < out.length; i++) somme += out[i] * i;
  out.push(somme % 103, STOP);
  return out;
}

function modulesCode128(code) {
  let bits = '';
  for (const s of symboles(code)) {
    const motif = MOTIFS[s];
    for (let i = 0; i < motif.length; i++) {
      bits += (i % 2 === 0 ? '1' : '0').repeat(Number(motif[i]));
    }
  }
  return bits;
}

function genererSvgCode128(code, { largeur = 200, hauteur = 70 } = {}) {
  const bits = '0'.repeat(10) + modulesCode128(code) + '0'.repeat(10); // zones de silence
  const lm = largeur / bits.length;
  let rects = '';
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] === '1') rects += `<rect x="${(i * lm).toFixed(2)}" y="0" width="${lm.toFixed(2)}" height="${hauteur}" fill="black" />`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${largeur}" height="${hauteur}" viewBox="0 0 ${largeur} ${hauteur}" preserveAspectRatio="none">${rects}</svg>`;
}

module.exports = { genererSvgCode128, modulesCode128 };
