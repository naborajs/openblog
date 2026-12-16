# Editorial review: Why I Don't Trust Cloudflare Tunnel for Everything

Article slug: `cloudflare-tunnel-trust-4201`

The article has no source records. OpenBlog is the displayed author, while
the article describes personal deployment choices. Confirm those choices with
the author or recast the piece as a general decision guide.

## Suggested corrections

- Cite [Cloudflare Tunnel fundamentals](https://developers.cloudflare.com/tunnel/concepts/)
  for outbound connections and the absence of a required public origin IP.
- Explain that public hostname routes expose an application to internet users
  unless additional access controls are configured. Cite the
  [Cloudflare Access guide](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/).
- Explain the trust boundary and availability dependencies with precise
  language. Review the deployed TLS configuration before claiming how traffic
  is handled in this particular setup.
- Remove the broad claim about free-tier rate limits unless a specific product
  limit and plan are identified and linked to current documentation.
- Describe private access options and their tradeoffs. Avoid implying a
  tunnel cannot be used for private applications.

These are proposed edits. The published article remains unchanged.
