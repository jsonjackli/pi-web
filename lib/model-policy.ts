export interface ModelRef {
  provider: string;
  modelId: string;
}

export interface CompanyModelPolicy {
  enforced: boolean;
  allowUserSwitching: boolean;
  defaultModel: ModelRef | null;
}

export function getCompanyModelPolicy(defaultModel: ModelRef | null = null): CompanyModelPolicy {
  const envProvider = process.env.PI_COMPANY_MODEL_PROVIDER?.trim();
  const envModelId = process.env.PI_COMPANY_MODEL_ID?.trim();
  const enforced = process.env.PI_COMPANY_MODEL_ENFORCED === "true" || Boolean(envProvider && envModelId);
  const allowUserSwitching = process.env.PI_COMPANY_MODEL_ALLOW_SWITCHING === "true";
  return {
    enforced,
    allowUserSwitching,
    defaultModel: envProvider && envModelId ? { provider: envProvider, modelId: envModelId } : defaultModel,
  };
}

export function enforceModelPolicy(requested: ModelRef | null, fallback: ModelRef | null = null): ModelRef | null {
  const policy = getCompanyModelPolicy(fallback);
  if (policy.enforced && policy.defaultModel) return policy.defaultModel;
  return requested ?? policy.defaultModel;
}
