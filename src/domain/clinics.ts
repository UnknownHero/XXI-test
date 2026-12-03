export const clinics = ['МХЦ', 'Детская', 'Реабилитация', 'Стоматология', 'Диагностика'] as const
export type Clinic = (typeof clinics)[number]
