/**
 * Whether the work says AI made it (agent.yaml credit_ai). On by default. Off: commits and pull requests get no
 * co-author or "generated with" lines, and the text written to the tracker and pull requests does not name the agent,
 * so the work reads as the person's own. Set wherever the configuration is loaded, like the stages' models.
 */
let creditAi = true;

export const aiCredit = {
  configure(value: boolean) {
    creditAi = value;
  },
  on() {
    return creditAi;
  },
};
