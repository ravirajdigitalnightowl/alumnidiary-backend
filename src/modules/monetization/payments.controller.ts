import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { RoleType, ScopeType } from '../../generated/prisma/client.js';
import { Public } from '../../common/decorators/public.decorator.js';
import { CurrentUser, type AuthUser } from '../../common/decorators/current-user.decorator.js';
import { RequireRoles } from '../../common/decorators/roles.decorator.js';
import { PaymentsService } from './payments.service.js';
import {
  ListPaymentOrdersQueryDto,
  MockCompletePaymentDto,
  RefundPaymentOrderDto,
} from './dto/payment.dto.js';

@ApiTags('Monetization — Payments & Webhooks')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Get('my-orders')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'List current user payment orders' })
  listMyOrders(@Query() query: ListPaymentOrdersQueryDto, @CurrentUser() user: AuthUser) {
    return this.paymentsService.listMyOrders(query, user);
  }

  @Get('revenue-summary')
  @ApiBearerAuth()
  @RequireRoles([RoleType.SUPER_ADMIN], { scopeType: ScopeType.PLATFORM })
  @ApiOperation({ summary: 'Platform revenue and refund summary (Super Admin only)' })
  getRevenueSummary() {
    return this.paymentsService.getRevenueSummary();
  }

  @Get('orders/:id')
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get a single payment order (owner or Super Admin)' })
  getOrderById(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.paymentsService.getOrderById(id, user);
  }

  @Post('orders/:id/mock-complete')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete/fail a mock order (dev-only when PAYMENT_DRIVER=mock)',
  })
  mockComplete(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MockCompletePaymentDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.paymentsService.mockCompleteOrder(id, dto, user, req.ip);
  }

  @Post('orders/:id/refund')
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Process full or partial refund (Super Admin or event manager)' })
  refundOrder(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RefundPaymentOrderDto,
    @CurrentUser() user: AuthUser,
    @Req() req: Request,
  ) {
    return this.paymentsService.refundOrder(id, dto, user, req.ip);
  }

  @Public()
  @Post('webhooks/:provider')
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Idempotent payment webhook handler (HMAC verified)' })
  handleWebhook(
    @Param('provider') provider: string,
    @Req() req: RawBodyRequest<Request>,
    @Body() body: Record<string, unknown>,
    @Headers('x-razorpay-signature') razorpaySignature?: string,
    @Headers('x-razorpay-event-id') razorpayEventId?: string,
  ) {
    return this.paymentsService.handleWebhook(
      provider,
      req.rawBody,
      body,
      razorpaySignature,
      razorpayEventId,
    );
  }
}
