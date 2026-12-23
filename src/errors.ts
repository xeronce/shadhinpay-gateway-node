export class ShadhinpayGatewayError extends Error {
  public readonly statusCode: number;
  public readonly responseBody: string;

  constructor(message: string, statusCode = 0, responseBody = '') {
    super(message);
    this.name = 'ShadhinpayGatewayError';
    this.statusCode = statusCode;
    this.responseBody = responseBody;
    Object.setPrototypeOf(this, ShadhinpayGatewayError.prototype);
  }
}
