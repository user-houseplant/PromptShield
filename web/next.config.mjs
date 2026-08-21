/** @type {import('next').NextConfig} */
export default {
  output: 'export',
  env: {
    NEXT_PUBLIC_POLICY_REGISTRY_ADDRESS: process.env.NEXT_PUBLIC_POLICY_REGISTRY_ADDRESS,
    NEXT_PUBLIC_GATEKEEPER_URL: process.env.NEXT_PUBLIC_GATEKEEPER_URL,
    NEXT_PUBLIC_PROJECT_ID: process.env.PROMPTSHIELD_PROJECT_ID,
    NEXT_PUBLIC_DEMO_AGENT_ADDRESS: process.env.DEMO_AGENT_ADDRESS,
  },
};
