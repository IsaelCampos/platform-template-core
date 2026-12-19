const models = {
  artigos_modelo: { classic: 'Carrossel clássico', magazine: 'Revista editorial', gallery: 'Galeria imersiva' },
  depoimentos_modelo: { split: 'Editorial Split', stack: 'Stacked Cards', focus: 'Editorial Focus' },
};
const valid = (key, value) => typeof value === 'string' && Object.hasOwn(models[key], value);
const select = (key, value) => valid(key, value) ? value : Object.keys(models[key])[0];
module.exports = { models, valid, select };
