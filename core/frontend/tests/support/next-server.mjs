export class NextResponse extends Response {
  static json(body, init) {
    return new NextResponse(JSON.stringify(body), {
      ...init,
      headers: { "content-type": "application/json", ...init?.headers },
    });
  }

  static redirect(url, init) {
    return new NextResponse(null, {
      status: 307,
      ...init,
      headers: { location: String(url), ...init?.headers },
    });
  }
}
