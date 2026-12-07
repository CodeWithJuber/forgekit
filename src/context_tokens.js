// The token estimate context assembly budgets with, on its own so that a module which only
// sizes text (a learned skill's cost) does not load the assembler, the atlas and preflight.

/** chars → tokens ESTIMATE (chars/3.6, consistent with the reuse estimator). It is not a
 *  model tokenizer: a hard window limit needs the target model's own tokenizer, so treat
 *  every budget here as an estimate with that stated basis. */
export const tokensOf = (text) => Math.ceil(String(text).length / 3.6);
/** How `tokens` is measured — reported with every assembly so nobody mistakes it for exact. */
export const TOKEN_ESTIMATE = "chars/3.6 estimate of the rendered block";
