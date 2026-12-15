<?php

namespace App\Tests\Service\Erp;

use App\Entity\ErpProduct;
use App\Repository\ErpProductRepository;
use App\Service\Erp\ErpProductExportService;
use App\Service\Erp\SageClient;
use Doctrine\ORM\EntityManagerInterface;
use PHPUnit\Framework\TestCase;
use Psr\Log\NullLogger;
use Symfony\Component\DependencyInjection\ParameterBag\ParameterBag;
use Symfony\Component\HttpClient\MockHttpClient;
use Symfony\Component\HttpClient\Response\MockResponse;

final class ErpProductExportServiceTest extends TestCase
{
    public function testExistingZeroReferenceIsReusedOnSuccessiveImports(): void
    {
        $catalog = json_encode([
            ['reference' => '0', 'designation' => 'Article actualisé', 'statut' => 'Actif'],
            ['designation' => 'Article sans référence', 'statut' => 'Actif'],
            ['reference' => '  ', 'designation' => 'Référence vide', 'statut' => 'Actif'],
        ], JSON_THROW_ON_ERROR);
        $sageClient = new SageClient(new MockHttpClient([
            new MockResponse('{"accessToken":"sage-token"}'),
            new MockResponse($catalog),
            new MockResponse($catalog),
        ]), new ParameterBag([
            'base_uri_sage' => 'https://sage.test',
            'sage_username' => 'user',
            'sage_password' => 'password',
        ]));

        $product = (new ErpProduct())
            ->setReference('0')
            ->setDesignation('Ancienne désignation')
            ->setHubspotObjectId('12345');
        $repository = $this->createMock(ErpProductRepository::class);
        $repository->expects(self::exactly(2))
            ->method('findIndexedByReferences')
            ->with(['0'])
            ->willReturn(['0' => $product]);
        $entityManager = $this->createMock(EntityManagerInterface::class);
        $entityManager->expects(self::once())
            ->method('persist')
            ->with(self::identicalTo($product));

        $service = new ErpProductExportService($sageClient, $repository, $entityManager, new NullLogger());

        self::assertSame(
            ['imported' => 1, 'created' => 0, 'updated' => 1, 'skipped' => 2, 'errors' => []],
            $service->importProductsFromErp(),
        );
        self::assertSame(
            ['imported' => 0, 'created' => 0, 'updated' => 0, 'skipped' => 3, 'errors' => []],
            $service->importProductsFromErp(),
        );
        self::assertSame('Article actualisé', $product->getDesignation());
        self::assertSame('12345', $product->getHubspotObjectId());
    }
}
