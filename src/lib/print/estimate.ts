import { fitsBed, type Model } from './model';

// Indicative shop rates in GBP. Isaac confirms supports, finishing and delivery separately.
export const materials = {
  'PLA+': { density: 1.24, perGram: 0.05, flow: 4 },
  PETG: { density: 1.27, perGram: 0.06, flow: 3.5 },
};
type Material = keyof typeof materials;

export const brands = ['Overture', 'Prusa'] as const;
export interface Filament {
  brand: (typeof brands)[number];
  material: Material;
  name: string;
  colour: string;
}

export const defaultFilament: Filament = {
  brand: 'Prusa',
  material: 'PETG',
  name: 'Neon Green',
  colour: '#9efe09',
};

export const filaments: readonly Filament[] = [
  { brand: 'Overture', material: 'PLA+', name: 'Pink', colour: '#ef98b2' },
  { brand: 'Overture', material: 'PLA+', name: 'White', colour: '#faf9f5' },
  { brand: 'Overture', material: 'PLA+', name: 'Space Grey', colour: '#626568' },
  { brand: 'Overture', material: 'PETG', name: 'Black', colour: '#101010' },
  { brand: 'Overture', material: 'PETG', name: 'White', colour: '#f6f5f0' },
  defaultFilament,
  { brand: 'Prusa', material: 'PETG', name: 'Matte Black', colour: '#191919' },
  { brand: 'Prusa', material: 'PETG', name: 'Carbon Fiber Black', colour: '#454746' },
  { brand: 'Prusa', material: 'PETG', name: 'Prusa Orange', colour: '#fa5200' },
];

export function filamentName({ brand, material, name }: Filament) {
  return [brand, material, name].join(' ');
}

export const setup = 3;
export const hourly = 1.5;
export function estimate(model: Model, material: Material, infill: number) {
  const { density, perGram, flow } = materials[material];
  const { dimensions, volume, area } = model;
  // Approximate two 0.4 mm walls and four 0.2 mm skins. Cap shell overlap
  // at solid volume for thin parts, then add 5% for priming and waste.
  const shell = Math.min(volume, area * 0.8);
  const plastic = (shell + ((volume - shell) * infill) / 100) * 1.05;
  const grams = (plastic / 1000) * density;
  const metres = plastic / (Math.PI * (1.75 / 2) ** 2) / 1000;
  const layers = Math.ceil(dimensions[2] / 0.2);
  const minutes = Math.ceil(5 + (plastic / flow + layers * 2) / 60);
  const pricePence = Math.round((setup + grams * perGram + (minutes / 60) * hourly) * 100);
  return {
    fits: fitsBed(model),
    size: dimensions.map((n) => Math.ceil(n * 100) / 100).join(' × ') + ' mm',
    filament: Math.ceil(grams) + ' g · ' + Math.ceil(metres * 10) / 10 + ' m',
    time: (minutes >= 60 ? Math.floor(minutes / 60) + ' h ' : '') + (minutes % 60) + ' min',
    pricePence,
    price: '£' + (pricePence / 100).toFixed(2),
  };
}

export const infillOptions = [10, 15, 20, 30, 50, 100];
