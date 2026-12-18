export const dev = process.env.DIRECTOR_DEV === '1'
export const product = dev ? 'Director Dev' : 'Director'
export const slug = dev ? 'director-dev' : 'director'
