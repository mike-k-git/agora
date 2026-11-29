export class NextResponse extends Response {
  static json(body, init) {
    return new NextResponse(JSON.stringify(body), {
      ...init,
      headers: { "content-type": "application/json", ...init?.headers },
    });
  }

  /** The proxy lets a request through; a test only needs to see that nothing redirected. */
  static next(init) {
    return new NextResponse(null, init);
  }

  static redirect(url, init) {
    return new NextResponse(null, {
      status: 307,
      ...init,
      headers: { location: String(url), ...init?.headers },
    });
  }
}

/** The proxy names it in its imports; tests hand it a plain object of the same shape. */
export class NextRequest extends Request {}
