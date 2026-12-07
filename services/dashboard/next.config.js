/** @type {import('next').NextConfig} */
const nextConfig = {
    output: 'standalone',
    // Las variables de entorno del servidor (ORCHESTRATOR_URL, INTERNAL_API_KEY, etc.)
    // se leen directamente desde process.env en las API routes del servidor.
    // No se exponen al cliente.
};

module.exports = nextConfig;
