import type { NextConfig } from 'next';
import { withWorkflow } from 'workflow/next';

const nextConfig: NextConfig = {
  // Fluid Compute (Node.js runtime) is the default on Vercel
};

export default withWorkflow(nextConfig);
