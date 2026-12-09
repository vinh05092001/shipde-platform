import { type ArgumentMetadata, HttpStatus, Injectable, type PipeTransform } from '@nestjs/common';
import { CanonicalApiException } from './auth.service';

/**
 * Every /auth body is a flat object of strings and booleans. A number, object or array in a field
 * (e.g. `{"email": 1}`) is a 400 VALIDATION_ERROR here, before the service calls string methods on
 * it, instead of surfacing as a runtime TypeError (security review P2-5).
 */
@Injectable()
export class FlatScalarBodyPipe implements PipeTransform {
  transform(value: unknown, metadata: ArgumentMetadata) {
    if (metadata.type !== 'body' || value === undefined || value === null) return value;
    const invalid = (field: string) =>
      new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Dữ liệu gửi lên không hợp lệ',
        false,
        undefined,
        [{ field, code: 'INVALID_TYPE', message: 'Giá trị không đúng kiểu dữ liệu' }]
      );
    if (typeof value !== 'object' || Array.isArray(value)) throw invalid('body');
    for (const [field, item] of Object.entries(value)) {
      if (
        item !== null &&
        item !== undefined &&
        typeof item !== 'string' &&
        typeof item !== 'boolean'
      )
        throw invalid(field);
    }
    return value;
  }
}
